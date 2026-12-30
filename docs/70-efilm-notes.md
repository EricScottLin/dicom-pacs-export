# eFilm 平台的实测笔记

记录 eFilm 网页查看器（`/adicomview/`）的接口行为，供后续维护与同类平台参考。
**不包含任何具体医院、患者或部署信息**（见 [PRIVACY.md](../PRIVACY.md)）。

## 1. 关键结论：不要驱动界面，直接调接口

最初的做法是"切序列 → 滚轮翻页 → 截获 XHR"。这条路有两个无法克服的问题：

1. **查看器会并发预取相邻序列**，全局截获无法按序列隔离，数据会混
2. **同一张图会以多种分辨率被请求**（缩略图 128px、显示尺寸、原始尺寸），
   去重后仍会并存，导致页数对不上

正确做法基于三个实测事实：

| 事实 | 怎么用 |
|---|---|
| `getStudy` 一次返回该检查的**全部影像**，每条自带 `fileName` 与 `filePath` | 枚举不需要翻页，也不会有污染 |
| 请求参数在**加密之前**可被截获 | 拿到 `filePath` 与请求模板 |
| 页面自带 `encryptAjaxParam` / `getAes` / `privateRSA` / `iv` | 可在页面内构造合法请求并解密响应 |

于是采集变成：`getStudy` 枚举 → 逐条 `getInfo` + `getJpeg` → 按 `filePath` 精确归属。
既没有污染，也没有分辨率混杂，还能指定想要的分辨率。

## 2. 明文截获怎么做

页面用 `CryptoJS.AES.encrypt` 加密请求参数。在**页面自身脚本之前**注入一段脚本，
用 `Object.defineProperty(window, 'CryptoJS', { set ... })` 在库被赋值的瞬间包住 `AES.encrypt`，
就能拿到加密前的明文。

要点：

- 注入必须在导航前完成（CDP `Page.addScriptToEvaluateOnNewDocument`，装完重新导航一次）
- `var CryptoJS = ...` 在全局赋值时会走 setter，所以这个办法可行
- 每次请求只加密一次，因此"最近一次明文"就是"当前请求的参数"
- **明文里含 `filePath`，而 `filePath` 含患者号与检查 UID**——它只在页面上下文里用，
  绝不写入产出、日志或指纹报告

## 3. 几个容易踩的坑

### 3.1 两个接口的 `filePath` 前缀不同

| 接口 | 期望的路径风格 |
|---|---|
| `getInfo` | `image/CT/<日期>/<患者号_检查UID>/<序列_实例_UID>` |
| `getJpeg` | `D:/imgTempDir/FTP/ImageLibN/image/CT/<...>` |

用 `getInfo` 的路径直接调 `getJpeg` 会得到 **HTTP 200 但响应体为空**，很难猜。
适配器里用"两个截获模板的路径差"推导前缀，**不硬编码机器路径**（不同部署可能不同）。

### 3.2 `seriesNumber` 字段是空的

接口返回的 `seriesNumber` 实测为空。真正的序列号在 `fileName` 前缀里：
`0601_000008_...` → 序列 601，`0002_...` → 序列 2。
所以分组要解析 `fileName` 前缀，不能信 `seriesNumber`。

### 3.3 请求参数带尺寸

`getJpeg` 的参数里有 `rows` / `columns`。查看器按显示尺寸请求，
所以"同一张图多个分辨率"是设计如此，不是故障。
取原始分辨率：先 `getInfo` 拿 `rows`/`columns`，再用它请求。

### 3.4 响应是明文 JPEG

`getJpeg` 的响应体**不加密**，就是 JPEG 字节（`FFD8` 开头）。
只有 `getInfo` / `getStudy` 的响应是 wrapped-key 加密信封。

## 4. 验证结果

以某个序列为例：

- 取到的帧数与该序列真实层数一致
- 每帧的 `imagePositionPatient` 在层法向量上的投影**全部唯一且严格单调递增**
- 逐帧封装成 Part 10 DICOM 后，pydicom 可正常读取、`pixel_array` 可解码
- 元数据齐全：IOP、PixelSpacing、SliceThickness、WC/WW、Rescale 都在

## 5. 对同类平台的启示

如果遇到另一个"页面内加密 + 查看器懒加载"的平台，先别急着做 UI 驱动。
按这个顺序试：

1. 有没有一个"一次返回全部实例清单"的接口？有 → api 驱动
2. 请求参数能不能在加密前截获？能 → 可以自己构造请求，不受查看器调度影响
3. 页面是否暴露了加密函数与密钥？是 → 不需要在 Node 侧重写算法
4. 都做不到，再退回 UI 驱动

`docs/research/series-scoping.md`（#19）要回答的问题，实际上已经被这个方案绕过了。
