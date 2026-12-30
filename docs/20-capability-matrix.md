# 能力矩阵

这份文档回答两个问题：

1. 一家医院的 PACS，在框架眼里属于哪种组合？
2. 已知有哪些组合、哪些能做、哪些做不了？

## 1. 主表

八个维度决定一个适配器的全部行为。任何一家医院都能用一行表示。

| 适配器 | auth | discover | acquire | crypto | payload | metaSource | paging | needsHuman |
|---|---|---|---|---|---|---|---|---|
| `efilm-2.0` | share-link | api | api | wrapped-key | jpeg | separate-response | none | false |
| `sm4-vue` | share-link | api | api | page-fn | dicom | dicom-tag | offset | false |
| `dicomweb-generic` | bearer / basic | dicomweb | wado | none | dicom | dicom-tag | offset | false |
| `dimse-generic` | dimse-ae | dimse | dimse-cget | none | dicom | dicom-tag | none | false |
| `login-form-generic` | login-form | api | api | page-fn | dicom | dicom-tag | offset | false |
| `manual-viewer` | manual | ui | ui-driven | wrapped-key | jpeg | none | lazy | **true** |

状态说明：`efilm-2.0` 已实测可用（**api 直调**，见 docs/70-efilm-notes.md）；`sm4-vue` 来自上游项目已验证；其余为规划中的通用实现。

## 2. 维度详解

### 2.1 auth —— 怎么进得去

| 取值 | 判定方法 | 实现代价 |
|---|---|---|
| `none` | 直接打开就有影像，无需任何登录 | 最低 |
| `share-link` | URL 里带长串参数（`no=` / `shareInfo=` / `sign=`），打开自动跳转到查看器 | 低 |
| `login-form` | 出现用户名密码框 | 中：需处理验证码/短信则升级为 `manual` |
| `bearer` | 需要 `Authorization: Bearer xxx`，通常是 API 场景 | 低 |
| `basic` | HTTP Basic，多为内网 PACS 网关 | 低 |
| `dimse-ae` | 不是 HTTP，用 AE Title + 主机端口 | 中：需 `dcmjs`/`dicom-dimse` 类库 |
| `manual` | 扫码、短信、图形验证码、SSO 跳转 | 高：只能有头模式，人工完成后自动接管 |

判定技巧：分享链接里的 `e=2` 之类参数常是有效期；`no=` 常是访问号。**不要尝试推测或构造这类参数**，只用别人给的。

### 2.2 discover —— 怎么知道有哪些序列

| 取值 | 特征 | 备注 |
|---|---|---|
| `api` | 有一个返回 JSON 的列表接口 | 最理想 |
| `dom` | 页面里已有序列列表（Vue/React 渲染出来的 DOM） | 读 textContent 或 `data-*` |
| `ui` | 必须点开某个菜单/标签才出现 | 触发一次后转 `dom` 读 |
| `dicomweb` | QIDO-RS：`/studies`、`/series`、`/instances` | 标准 |
| `dimse` | C-FIND | 标准 |
| `none` | 单张分享、无列表 | 由 `query` 直接构造任务 |

**`imageCount` 不可信是常态。** 实测 eFilm 缩略图写 `17`，实际序列 59 层，薄层序列写 `108`，实际 472 层。因此 core 一律以实际取到的帧数为准，`imageCount` 只用于日志预估。

### 2.3 acquire —— 怎么拿到那一张

这是最关键的维度，也是本框架与现有工具最大的差异点。

| 取值 | 特征 | 实现要点 |
|---|---|---|
| `api` | 页面里能直接 `fetch` 到取图接口，参数是 instanceUid 之类 | 在页面上下文调用，自动带登录态 |
| `ui-driven` | **没有"取第 N 张"的接口**，影像由查看器按需加载 | 必须：切序列 → 翻页触发 → 截获 XHR |
| `wado` | `GET /studies/{uid}/series/{uid}/instances/{uid}` 等 | 标准，注意 `multipart/related` |
| `dimse-cget` | C-GET，按 SOP Instance UID 取 | 标准 |

判定方法：打开 F12 → Network → 翻几层影像 → 看有没有"每次翻页发一个取图请求"。

- 有，且请求里带 instanceUid → `api`
- 有，但请求参数是加密串/索引，且不翻页就没数据 → `ui-driven`
- 完全看不到取图请求（WebSocket 推流、canvas 直绘）→ 见 §5 难支持情形

`ui-driven` 的通用套路（core 已封装成 `capture` + `scrollUntil`）：

```
capture.reset()
切到目标序列
循环：滚轮翻页 → 收集新出现的 (getJpeg, getInfo) 响应对
直到：连续 N 次翻页无新帧，或达到已知末尾
```

### 2.4 crypto —— 数据是明文还是加密

> **重要经验（eFilm 实测）**：`encryptAjaxParam` 这类"页面内加密"的平台，
> 加密**之前**的明文可以在页面里截获（包住 `CryptoJS.AES.encrypt` 即可）。
> 拿到明文后，请求参数（常常包含 filePath / 实例 UID）就完全可见，
> 于是可以把"只能翻页截获"变成"按 UID 精确直调"。详见 docs/70-efilm-notes.md。


| 取值 | 特征 | 实现要点 |
|---|---|---|
| `none` | 直接可读 | — |
| `page-fn` | 页面里有加密/签名函数（`SM4Util`、`encryptAjaxParam`、`generateEncryptData`） | 在页面上下文调用它，不重写算法 |
| `wrapped-key` | 每个请求参数里有 `{sign, aesKey, nonceStr, timestamp, encryptData}`，`aesKey` 是 RSA 加密后的对称密钥，**响应也带一套** | 用页面里的私钥/解密函数解响应；密钥从请求体或响应体取，不硬编码 |
| `client-cert` | mTLS | 需要证书文件 |

`wrapped-key` 的通用形态（实测两家国产平台高度一致，疑似同一套方案）：

```
请求: { sign, signType:'SHA256', aesKey:<RSA(随机16字节)>, nonceStr, timestamp, encryptType:'AES', encryptData:<AES-CBC(JSON)> }
响应: { status, message, encrypt: { aesKey:<RSA(另一个随机密钥)>, encryptData:<AES-CBC(明文)> } }
```

注意**请求和响应用的密钥不同**，不能用请求的密钥解响应。签名通常是 `HmacSHA256('aesKey=..&content=..&nonceStr=..&timestamp=..', aesKey)`。

### 2.5 payload —— 拿到的是什么

`dicom`（原始） > `jpeg2000`（无损压缩，需 imagecodecs） > `jpeg`（有损渲染图） > `pdf`（报告）

只有 `dicom` 能保留完整动态范围与定量能力。`jpeg` 必须配 `metaSource` 才能封装回 DICOM，否则只能当截图归档。

### 2.6 metaSource —— 元数据从哪来

`dicom-tag`（就在文件里）/ `separate-response`（另一个接口，需按 UID 配对）/ `inline`（同一响应 JSON 内嵌）/ `none`。

**配对是重点**：`separate-response` 时图像与元数据是两串独立响应，必须用 `sopInstanceUid` 关联，不能靠顺序。实测中两者数量会因懒加载重复而错位（806 信息 vs 814 图像），去重后才 1:1。

### 2.7 paging

`none` / `offset` / `cursor` / `lazy`。`lazy` 是唯一"不翻页就拿不到"的类型，必须配 `ui-driven`。

### 2.8 needsHuman

`true` 时 core 强制有头浏览器，等用户点完再继续。这是承认"有些平台就是过不去自动化的"，不硬刚。

## 3. 合法组合

不是所有组合都成立，core 加载时校验：

| 组合 | 是否合法 | 原因 |
|---|---|---|
| `acquire: ui-driven` + `paging: lazy` | ✅ | 典型网页查看器 |
| `acquire: ui-driven` + `paging: none` | ✅ | 单图查看器 |
| `acquire: api` + `paging: lazy` | ⚠️ | 矛盾：能直调就不需要懒加载，检查声明 |
| `acquire: wado` + `crypto: wrapped-key` | ❌ | WADO 是明文标准 |
| `payload: jpeg` + `metaSource: none` | ⚠️ | 只能存截图，不能封装 DICOM，需 `--allow-loose` |
| `auth: manual` + 无头模式 | ❌ | 强制有头 |
| `discover: none` + `seriesUid` 未由 query 提供 | ❌ | 无任务可生成 |

## 4. 一家新医院怎么判定（排查清单）

按顺序回答，答案直接映射到能力声明：

1. 打开分享链接，需要登录吗？→ `auth`
2. 按 F12 → Network，能看到返回 JSON 的"检查/序列列表"请求吗？→ `discover`
3. 把 Network 按 XHR 过滤，翻 3 层影像，有取图请求吗？
   - 每翻一层发一个 → `acquire: api` 或 `ui-driven`（看参数是否含 UID）
   - 完全没有 → 见 §5
4. 取图请求的响应类型是什么？`application/dicom` → `dicom`；`image/jpeg` → `jpeg`
5. 响应是明文还是密文（看开头是不是 `{"status":...}`）？→ `crypto`
6. 层信息（层厚、窗宽窗位、像素间距）在 DICOM 里，还是另一个接口？→ `metaSource`
7. 一屏一屏翻，翻到底才出全部影像吗？→ `paging`

回答完这 7 个问题，适配器要做什么就定了。把答案填进 `doctor --report` 的输出即可（见贡献指南）。

## 5. 难支持 / 不支持的情形

诚实标注，不硬刚：

| 情形 | 表现 | 结论 |
|---|---|---|
| OCX / ActiveX 控件 | 老 IE 专用查看器 | ❌ 不支持，只能换医院提供的其他导出方式 |
| Java Applet | 已被现代浏览器淘汰 | ❌ 不支持 |
| WebSocket 推流 + canvas 直绘 | 无 HTTP 取图请求，像素只在 canvas | ⚠️ 只能逐屏截图（`canvas.toDataURL`），非原始数据 |
| 加密视频流（H.264 分片） | 影像被当视频播 | ⚠️ 可解出视频帧，但非 DICOM 语义 |
| 硬件绑定 / 客户端证书 | 需要 USB Key | ❌ 自动化不了 |
| 短信/扫码强验证 | 每次访问都要 | ⚠️ `needsHuman: true`，人工过一次会话 |
| DRM 包裹的 DICOM | 文件加密，需播放器解密 | ❌ 不破解 |
| 服务端加水印/降采样 | 拿到的就是压缩图 | ⚠️ 能拿但质量受限，需在报告里注明 |

最后一种尤其要说清楚：**如果平台给的就是渲染过的 JPEG，那归档的也只能是渲染图**。元数据可以让它重新变成合法 DICOM，但像素精度回不去了。这一点必须写进导出报告的 `quality` 字段，避免被当成原始数据使用。
