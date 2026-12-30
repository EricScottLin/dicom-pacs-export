# 适配器接口设计

本文定义"一家医院/一个厂商"要接入本框架时必须实现的东西。目标是：

- 新增一个**厂商/产品** = 写一个目录，不改 core；新增一家医院 = 加一行 `deployments/<hospital>.json`
- 同厂商不同医院的差异用 `overrides` 局部覆盖，超过 3 项或改 `capabilities` 时应拆成独立适配器
- 适配器作者不需要理解 CDP、断点续传、DICOM 封装
- 契约能在没有真实链接的情况下被测试

## 1. 分层与职责

| 层 | 职责 | 不允许做的事 |
|---|---|---|
| `bin/cli` | 参数解析、命令分发、人类可读输出 | 碰平台细节 |
| `core` | 启动浏览器、会话等待、编排流水线、断点续传、去重排序、写盘、校验、脱敏报告 | 硬编码任何平台 URL/选择器 |
| `dcm` | JPEG+元数据 → Part 10 DICOM、DICOM 校验 | 知道来源是网页还是 DICOMweb |
| `adapters` | 回答"这家医院怎么取" | 自己写盘、自己排序、自己重试 |

依赖方向单向：`bin → core → dcm`，`core → adapters`（通过注册表，反向依赖用注入）。

## 2. 流水线阶段

```
probe ──▶ open ──▶ discover ──▶ plan ──▶ acquire ──▶ decode ──▶ assemble ──▶ verify ──▶ report
 探测      建会话    枚举检查/序列   生成任务    取一帧      解密/解码    排序去重封装   完整性校验   汇总
```

- `plan / assemble / verify / report` 由 core 实现，适配器不参与。
- 适配器可选实现 `probe / open / discover / acquire / decode`。
- 某个阶段未实现时，core 用该 `capabilities` 声明的默认实现（例如 `crypto: 'none'` 时 `decode` 就是恒等函数）。

## 3. 能力声明

适配器导出一个对象，`capabilities` 决定 core 怎么调度，也决定"哪些方法必须有"。

```js
module.exports = {
  id: 'efilm-2.0',            // 全局唯一，用作目录名与 fixture 目录名
  version: '1.0.0',           // 适配器自身版本，契约破坏时升主版本
  contract: 1,                // 依赖的框架契约版本；不匹配时 core 拒绝加载

  capabilities: {
    auth:       'share-link',
    discover:   'ui',
    acquire:    'ui-driven',
    crypto:     'wrapped-key',
    payload:    'jpeg',
    metaSource: 'separate-response',
    paging:     'lazy',
    needsHuman: false,
  },

  probe, open, discover, acquire, decode,
  close,
};
```

### 3.1 字段取值

| 字段 | 取值 | 含义 |
|---|---|---|
| `auth` | `none` | 匿名可直接访问 |
| | `share-link` | 分享 URL 自带令牌，打开即登录 |
| | `login-form` | 需要填账号密码 |
| | `bearer` / `basic` | DICOMweb 常见 |
| | `dimse-ae` | 传统 PACS 的 AE Title + 主机端口 |
| | `manual` | 必须人工操作（扫码/短信/验证码），只能有头模式 |
| `discover` | `api` | 有列目录接口 |
| | `dom` | 只能从页面 DOM 里读序列列表 |
| | `ui` | 需要操作界面才出列表 |
| | `dicomweb` | QIDO-RS |
| | `dimse` | C-FIND |
| | `none` | 单张/单序列，无列表（如单图分享） |
| `acquire` | `api` | 页面内直调取图接口 |
| | `ui-driven` | 必须驱动查看器，从网络响应里截获 |
| | `wado` | WADO-RS / WADO-URI |
| | `dimse-cget` | C-GET |
| `crypto` | `none` | 明文 |
| | `page-fn` | 调用页面里现成的加密函数（如 `SM4Util`） |
| | `wrapped-key` | 请求自带用 RSA 公钥包裹的对称密钥，响应用它解 |
| | `client-cert` | mTLS |
| `payload` | `dicom` | 原始 DICOM 二进制 |
| | `jpeg` / `jpeg2000` / `png` | 渲染图 |
| | `pdf` | 报告类 |
| | `mixed` | 序列间不一致 |
| `metaSource` | `dicom-tag` | 元数据就在 DICOM 里 |
| | `separate-response` | 另一个接口单独给 |
| | `inline` | 同一响应里内嵌 JSON |
| | `none` | 无元数据 |
| `paging` | `none` | 一次给全 |
| | `offset` | 分页参数 |
| | `cursor` | 游标 |
| | `lazy` | 查看器懒加载，翻到哪取到哪 |
| `needsHuman` | `true/false` | 是否需要人工介入；为 `true` 时 core 强制有头模式 |

### 3.2 声明即校验

core 加载适配器时校验：

| 声明 | 必须实现 | core 额外注入 |
|---|---|---|
| `acquire: 'ui-driven'` | `acquire` | `ctx.capture`、`ctx.ui` |
| `crypto: 'page-fn'` | `decode` | `ctx.page`（页面上下文） |
| `auth: 'manual'` | `open` | 有头浏览器 + 等待人工完成 |
| `discover: 'none'` | — | 由 `query` 直接构造单序列任务 |
| `payload: 'jpeg'` | `decode` 或 `metaSource != 'none'` | `ctx.dcm.build()` |

不满足则启动即报错，并说明缺哪个方法，不进入下载。

## 4. 方法契约

所有方法都是 `async`，失败抛 `AdapterError`（见 §8）。

### 4.1 probe

```js
/**
 * 可选。用于自动识别"这个 URL 该交给谁"。
 * @param {{url: string, hints?: object}} ctx
 * @returns {Promise<{score: number, evidence: string[]}>}  score 0~1
 */
async probe(ctx)
```

`score > 0.5` 视为可接管。core 取所有适配器里 score 最高的；无人认领则打印已注册的适配器清单并提示"可能需要新增适配器"。

### 4.2 open

```js
/**
 * 建立会话。core 已启动浏览器并导航完成（普通浏览器类来源）；
 * DICOMweb/DIMSE 类来源 core 不启动浏览器，ctx 中无 page。
 * @param {OpenContext} ctx
 * @returns {Promise<Session>}
 */
async open(ctx)
```

### 4.3 discover

```js
/**
 * @param {Session} session
 * @param {Query} query   // {studyDate?, accessionNumber?, seriesNumber?, limit?}
 * @returns {Promise<Study[]> | AsyncIterable<Study>}
 */
async discover(session, query)
```

返回结构（`Study` / `Series`）：

```js
Study = {
  studyUid: string,
  studyDate?: 'YYYY-MM-DD',
  modality?: string,
  description?: string,
  series: Series[],
}

Series = {
  seriesUid: string,          // 必填，用作去重与目录名
  seriesNumber?: number,
  description?: string,
  imageCount?: number,        // 未知时用 null，core 以实际取到的为准
  sortKey?: any,              // 可选，序列排序依据
}
```

`imageCount` 未知是允许的：eFilm 这类平台缩略图上写 17、实际序列有 59 层，**以实际取到的为准**，`imageCount` 只用于进度预估。

### 4.4 acquire

```js
/**
 * 取一帧。core 逐帧调用，并发度由 core 控制。
 * @param {Session} session
 * @param {Task} task   // {studyUid, seriesUid, index, total?}
 * @returns {Promise<Frame>}
 */
async acquire(session, task)
```

`acquire` 只需保证"能拿到"，**不需要保证顺序、不需要去重、不需要重试**——这三件事 core 负责。

**返回 `null` 表示该序列已经没有更多帧**，core 据此结束这个序列的采集。
这一点对 `ui-driven` 类尤其重要：看不到总数时，只能靠适配器主动表示耗尽。

对 `ui-driven` 类，core 会把 `ctx.capture` 交给适配器：适配器负责"触发加载"（点序列、滚轮、调页面内部函数），然后 `await ctx.capture.wait(pattern)` 拿到响应。**触发方式允许 platform-specific，截获与超时处理由 core 统一**。

### 4.5 decode

```js
/**
 * 把原始响应变成可用数据。crypto: 'none' 时可不实现。
 * @param {Frame} frame
 * @param {DecodeContext} ctx   // {page?, keys?, dcm}
 * @returns {Promise<Decoded>}
 */
async decode(frame, ctx)
```

### 4.6 close

```js
/**
 * 释放会话资源（登出、关闭连接）。可选。
 */
async close(session)
```

## 5. 数据结构

### 5.1 Session

```js
Session = {
  kind: 'browser' | 'http' | 'dimse',
  page?: Page,            // kind='browser' 时由 core 提供（CDP Page）
  baseUrl?: string,
  token?: string,         // 不要求适配器自己管，但可读
  meta?: object,          // 适配器自定义，跨方法传递
  capture?: Capture,      // ui-driven 时注入
  ui?: UiHelpers,         // 可选的通用页面操作封装
}
```

### 5.2 Frame

```js
Frame = {
  seriesUid: string,
  index: number,          // core 分配的稳定序号，仅用于日志
  bytes: Uint8Array,      // 原始响应字节
  mime: string,           // 'image/jpeg' | 'application/dicom' | 'application/pdf'
  meta?: CanonicalMeta,   // 平台的层信息，能填多少填多少
  request?: object,       // 可选，调试用（脱敏后入 fixture）
  capturedAt?: number,
}
```

### 5.3 CanonicalMeta

**这是 JPEG 能封装成 DICOM 的前提**，也是所有来源的统一元数据视图。字段名与 DICOM 标签一一对应，未取到的字段留空。

| 字段 | 对应标签 | 用途 |
|---|---|---|
| `sopInstanceUid` | (0008,0018) | 去重、文件名 |
| `sopClassUid` | (0008,0016) | 封装时决定 SC / 多帧 |
| `seriesInstanceUid` | (0020,000E) | 序列目录 |
| `studyInstanceUid` | (0020,000D) | 检查目录 |
| `instanceNumber` | (0020,0013) | 排序 |
| `imagePositionPatient` | (0020,0032) | 排序（主） |
| `imageOrientationPatient` | (0020,0037) | 重建参考 |
| `pixelSpacing` | (0028,0030) | 定量分析必需 |
| `sliceThickness` | (0018,0050) | 同上 |
| `rows` / `columns` | (0028,0010/0011) | 封装必需 |
| `windowCenter` / `windowWidth` | (0028,1050/1051) | 默认显示 |
| `rescaleSlope` / `rescaleIntercept` | (0028,1053/1052) | HU 换算 |
| `modality` | (0008,0060) | 标识 |
| `seriesNumber` / `seriesDescription` | (0020,0011) / (0008,103E) | 目录名 |
| `patientId` / `patientName` / `patientBirthday` / `patientSex` | (0010,xxxx) | 仅在用户显式要求保留时写入 |
| `studyDate` / `studyTime` | (0008,0020/0030) | 归档 |

> 隐私默认策略：封装 DICOM 时**默认不写入患者姓名与 ID**，用 `--keep-phi` 显式开启。原始 DICOM 源则原样保留（那是医院给的原始数据）。

### 5.4 Decoded

```js
Decoded = {
  bytes: Uint8Array,      // 解码/解密后的字节
  mime: string,
  meta?: CanonicalMeta,   // 可覆盖或补充 Frame.meta
}
```

## 6. core 提供的工具

### 6.1 ctx.capture（ui-driven 必需）

```js
Capture = {
  // 安装拦截（core 在导航前注入，适配器一般不用调用）
  install(page): Promise<void>,

  // 等待匹配的响应并取出；超时抛 AdapterError('CAPTURE_TIMEOUT')
  wait(pattern: RegExp | (url) => boolean, opts?: {timeout?: number}): Promise<Captured>,
  // 取走已缓存但不匹配游标的历史响应
  take(pattern): Promise<Captured | null>,

  // 清空缓冲与游标，切序列前调用
  reset(): Promise<void>,
}

Captured = {
  url: string,
  method: string,
  status: number,
  requestBody?: string,
  responseBytes: Uint8Array,
  responseText?: string,
  contentType: string,
}
```

### 6.2 ctx.ui（可选通用页面操作）

```js
UiHelpers = {
  click(selector), clickAt(x, y), scroll(delta, times),
  waitFor(selector, opts), text(selector),
  evaluate(fn, ...args),   // 在页面上下文求值
  scrollUntil(fn, opts),   // 反复滚轮直到 fn 返回真（适合懒加载）
}
```

新适配器优先用 `ui` 的通用方法；确实不通用时，允许用 `evaluate` 写平台专属逻辑，但**必须集中在适配器目录内**。

### 6.3 ctx.dcm

```js
Dcm = {
  // JPEG/PNG + CanonicalMeta → Part 10 DICOM
  build(decoded, meta, opts): Uint8Array,
  verify(bytes): {ok: boolean, reason?: string},
}
```

## 7. 排序、去重、命名（core 负责）

- **排序**：优先 `imagePositionPatient` 沿法向量投影，其次 `instanceNumber`，都没有则按取回顺序。同一 z 的重复帧视为同层。
- **去重**：`(seriesUid, contentHash)` 双重判重；懒加载会重复吐同一张，这是常态。
- **命名**：
  ```
  <outDir>/<studyDate>_<modality>_<studyUid尾6>/
    SE<seriesNumber>_<seriesDescription清理>/
      IM<位序4位>_<sopInstanceUid尾8>.<dcm|jpg>
  ```
- **断点续传**：`<outDir>/.progress.json` 记录已完成 `(seriesUid, sha256)`，重跑跳过。

## 8. 错误模型

```js
class AdapterError extends Error {
  code;      // 见下表
  retryable; // 是否可重试
  detail;    // 脱敏后的上下文，会进诊断报告
}
```

| code | 含义 | core 行为 |
|---|---|---|
| `PROBE_MISS` | 不确定是否该接管 | 跳过该适配器 |
| `SESSION_EXPIRED` | 分享链接过期 / 未登录 | 立即终止，提示换链接 |
| `LOGIN_REQUIRED` | 需要人工登录 | 切有头模式提示用户 |
| `CAPTURE_TIMEOUT` | 触发了但没等到响应 | 重试（指数退避，最多 3 次） |
| `CAPTURE_EMPTY` | 响应为空 | 重试；连续空则跳过该帧并记录 |
| `DECODE_FAILED` | 解密/解码失败 | 不重试，记录后继续 |
| `RATE_LIMITED` | 429 / 风控页 | 指数退避，超阈值终止 |
| `UNSUPPORTED` | 该平台技术不支持（如 OCX） | 明确报"不支持"+原因 |

**所有重试与退避都在 core**，适配器不写 sleep 循环。

## 9. 参考实现 A：efilm-2.0（api 直调）

**重要**：这个适配器最初是 `ui-driven`（切序列 + 滚轮翻页 + 截获 XHR），后来重写成了 `api`。
这次重写本身就是一条重要的设计教训，完整记录见 [docs/70-efilm-notes.md](70-efilm-notes.md)。

### 9.1 为什么放弃 UI 驱动

`ui-driven` 有两个无法克服的问题：

1. 查看器会**并发预取相邻序列**，全局截获无法按序列隔离
2. 同一张图会以**多种分辨率**被请求（缩略图 / 显示尺寸 / 原始尺寸），去重后仍并存

结果是拿到的数据既混又不全。这不是实现不够细，是路线本身有问题。

### 9.2 现在的做法

三个实测事实让 api 直调成为可能：

| 事实 | 用途 |
|---|---|
| `getStudy` 一次返回全部影像，每条自带 `fileName`（前 4 位是序列号）与 `filePath` | 枚举不用翻页 |
| 请求参数在**加密之前**可在页面内截获（包住 `CryptoJS.AES.encrypt`） | 拿到 `filePath` 与请求模板 |
| 页面自带 `encryptAjaxParam` / `getAes` / `privateRSA` / `iv` | 在页面内构造合法请求并解密响应 |

流程映射：

| 阶段 | 动作 |
|---|---|
| `open` | 注入明文截获器 → **重新导航**（让拦截器先于页面脚本）→ 等到加密函数与请求模板就绪 |
| `discover` | `getStudy` → 按 `fileName` 前缀分组（`seriesNumber` 字段实测为空） |
| `acquire` | 逐条：`getInfo` 拿元数据 → 用元数据里的 `rows/columns` 调 `getJpeg` 取原始分辨率 |
| `decode` | JPEG 是明文，恒等；元数据已在 `acquire` 里解好 |

### 9.3 两个必须记住的坑

1. **两个接口的 `filePath` 前缀不同**。`getInfo` 用相对路径（`image/CT/...`），
   `getJpeg` 要机器绝对前缀（`D:/imgTempDir/FTP/...`）。用错会得到 **HTTP 200 但空响应体**。
   适配器从两个截获模板的路径差异推导前缀，不硬编码。
2. **明文里含 `filePath`，而 `filePath` 含患者号与检查 UID**。它只在页面上下文里流转，
   绝不写入产出、日志或指纹报告。

### 9.4 验证

- 单序列取到的帧数 == 真实层数
- 层面位置在法向量上的投影全部唯一且严格单调递增
- 封装成 Part 10 DICOM 后 pydicom 可解码

### 9.5 给同类平台的推广

遇到"页面内加密 + 懒加载查看器"的平台，先按这个顺序试，别一上来就做 UI 驱动：

1. 有没有"一次返回全部实例清单"的接口？
2. 请求参数能不能在加密前截获？
3. 页面是否暴露加密函数与密钥？

三个都"是" → api 直调；都"否" → 才退回 UI 驱动。

## 10. 参考实现 B：sm4-vue（API 驱动）

能力：`share-link / api / api / page-fn / dicom / dicom-tag / offset`

流程映射：

| 阶段 | 动作 |
|---|---|
| `open` | 导航 → 等 `#app` 上的 Vue store 就绪（`staticKey` 存在） |
| `discover` | 页面内 `fetch(GetImageInfoBySeriesIds)`，拿 `instanceUid` 列表 |
| `acquire` | 页面内 `fetch(GetImagePath2)`，直接返回 DICOM 字节 |
| `decode` | 不需要（`crypto: 'page-fn'` 由页面自身完成加密，响应是明文） |

这个实现证明：`crypto: 'page-fn'` 时适配器几乎不用碰解密，因为加密由页面自己的函数做，响应本身不加密。

## 11. 参考实现 C：dicomweb-generic

能力：`bearer / dicomweb / wado / none / dicom / dicom-tag / offset`

无浏览器，纯 HTTP：QIDO-RS 枚举 → WADO-RS 取 `multipart/related` 或单帧 → 每帧即原始 DICOM。`decode` 需要剥 multipart 边界。

## 12. 明确不做的事

- **不内置任何密钥/公钥/token**。密钥一律从页面运行时读取（`wrapped-key` 用的 RSA 公钥也从页面取）。这样平台轮换密钥不会让工具失效，也不构成凭据泄露。
- **不猜 URL**。所有接口路径来自实际观察到的请求，写进适配器并在 README 标注来源。
- **不并发轰炸**。默认串行 + 帧间延迟，`--concurrency` 上限 3，遵守 robots 与平台条款。
- **不做通用破解**。遇到 DRM、加密视频流、硬件绑定、需短信验证的，直接标 `UNSUPPORTED` 并说明原因，不留后门。
- **不承诺通用**。适配器契约覆盖的是"能观察到的请求"，不是"任意黑盒"。
