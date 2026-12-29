# 60 · 参考项目审计：可参考 / 可复用 / 可贡献

> 审计对象：Node.js 22、零运行时依赖、MIT 协议的云 PACS 影像导出工具（厂商适配器 + host 登记表）。
> **数据来源与口径**：所有仓库元数据经 GitHub REST API 于 **2026-12-29** 抓取（`/repos/{owner}/{repo}` 的 `license.spdx_id`、`stargazers_count`、`pushed_at`、`language`、`archived`；`/contents/` 查根目录文件）。Star 数是当日快照，会变；**没有写进来的数字一律是没核实，不是猜的**。
> **活跃度判定**：`pushed_at` 晚于 2025-12-29 视为近 12 个月内有提交。
> **许可证口径**：`license.spdx_id` 为空或 `NOASSERTION` 时，另行查 LICENSE 文件确认，仍无法确认则写"需核实"。

---

## 1. 结论摘要（最重要的 5 条）

1. **唯一真正"零运行时依赖"且能直接用的库是 [`dcmjs-org/dicomweb-client`](https://github.com/dcmjs-org/dicomweb-client)**：MIT、160★、2026-12-04 仍在提交、`package.json` 的 `dependencies` 为空。它是本类项目里最值得"当依赖用"的候选；其余 DICOM 库（dcmjs、dcmjs-dimse、dcmjs-codecs）都带一串依赖，只能参考或当 devDependency。
2. **`hanyuana/dicom-cloud-exporter` 与本项目几乎是同一个命题**：MIT、`dependencies: {}`、`engines.node >= 22`、同样用 CDP 复用浏览器登录态、同样针对 SM4 加密的国产云 PACS。但它只把原始 `DICM` 字节落盘，**不做 Part 10 封装**，且 0★、单人、无 CONTRIBUTING——适合"读代码 + MIT 移植（保留版权声明）"，不适合当依赖。
3. **国密不需要任何第三方库**：本机实测 Node **v22.23.3** 的 `crypto.getCiphers()` 含 `sm4 / sm4-cbc / sm4-ecb / sm4-ctr / sm4-cfb / sm4-ofb`，`getHashes()` 含 `sm3`，`getCurves()` 含 `SM2`，且 `createCipheriv('sm4-cbc')` 实测加密成功、`sm3` 摘要实测输出正确。`sm-crypto` 已 **archived**、`gm-crypto`/`gm-crypt` 最后提交都在 2023 年——都不该引入。
4. **真正的空缺（也就是我们自己要写的三块）**：① 极简 Part 10 写入器（JPEG 封装成 Secondary Capture，`1.2.840.10008.5.1.4.1.1.7`）；② 极小 CDP 客户端；③ 最小 DIMSE C-FIND/C-GET。现有 JS 实现要么带依赖（dcmjs-dimse），要么已停更（OHIF/dicom-dimse，2018）。
5. **已知的"不能碰"**：[`Kaciras/cloud-dicom-downloader`](https://github.com/Kaciras/cloud-dicom-downloader)（127★，最像的 Python 同类）实际是 **MIT + Commons Clause**——附加"不得销售"条款，非 OSI 开源，**不能把代码并进 MIT 项目**；`knopkem/dicomweb-pacs`、`knopkem/dicom-dimse-native` 的 `spdx_id` 为 `NOASSERTION`（许可未声明，复制代码前必须问作者）。

---

## 2. 分类表格

> 复用方式：**可依赖** = 可直接进 `dependencies` / **参考** = 读代码自己实现（MIT 兼容时允许移植+署名）/ **不可用** = 技术栈或许可不合适。

### 2.1 云 PACS 分享链接导出类

| 项目 | 许可证 | Star | 最近提交 | 语言 | 复用方式 | 兼容性 |
|---|---|---|---|---|---|---|
| [hanyuana/dicom-cloud-exporter](https://github.com/hanyuana/dicom-cloud-exporter) | MIT | 0 | 2026-11-04 | JavaScript | 参考（可移植） | 兼容 |
| [acshameless/ct-dicom-exporter](https://github.com/acshameless/ct-dicom-exporter) | MIT | 0 | 2026-12-26 | JavaScript | 参考（Agent Skill 文档） | 兼容 |
| [jundadu/ct-dicom-exporter](https://github.com/jundadu/ct-dicom-exporter) | MIT | 0 | 2026-12-20 | 标记 None（含 `pyproject.toml`，实为 Python） | 仅参考（架构） | 兼容（不同语言） |
| [Kaciras/cloud-dicom-downloader](https://github.com/Kaciras/cloud-dicom-downloader) | `NOASSERTION` → LICENSE 为 **MIT + Commons Clause** | 127 | 2026-10-14 | Python | 不可用 | **不兼容** |

### 2.2 DICOMweb 客户端（JS/Node）

| 项目 | 许可证 | Star | 最近提交 | 语言 | 复用方式 | 兼容性 |
|---|---|---|---|---|---|---|
| [dcmjs-org/dicomweb-client](https://github.com/dcmjs-org/dicomweb-client) | MIT | 160 | 2026-12-04 | JavaScript | **可依赖**（deps 为空） | 兼容 |
| [ImagingDataCommons/dicomweb-client](https://github.com/ImagingDataCommons/dicomweb-client) | MIT | 131 | 2026-12-24 | Python | 仅参考（协议行为） | 兼容 |
| [Zaid-Safadi/dicom-webJS](https://github.com/Zaid-Safadi/dicom-webJS) | MIT | 13 | 2026-09-25 | TypeScript（但根目录含 `Demo.sln`，疑 .NET 仓） | 不可用 | 兼容但技术栈不适用 |
| [knopkem/dicomweb-pacs](https://github.com/knopkem/dicomweb-pacs) | `NOASSERTION`（需核实） | 127 | 2026-03-22 | TypeScript | 仅参考 | 许可证需核实 |

### 2.3 DIMSE（C-FIND / C-GET）Node 实现

| 项目 | 许可证 | Star | 最近提交 | 语言 | 复用方式 | 兼容性 |
|---|---|---|---|---|---|---|
| [PantelisGeorgiadis/dcmjs-dimse](https://github.com/PantelisGeorgiadis/dcmjs-dimse) | MIT | 89 | 2026-11-24 | JavaScript | 参考（8 个运行时依赖） | 兼容 |
| [OHIF/dicom-dimse](https://github.com/OHIF/dicom-dimse) | MIT | 42 | 2018-09-17 | JavaScript | 参考（已停更） | 兼容 |
| [knopkem/dicom-dimse-native](https://github.com/knopkem/dicom-dimse-native) | `NOASSERTION`（需核实） | 59 | 2026-03-22 | C（Node 原生插件） | 不可用（需编译） | 许可证需核实 |

### 2.4 DICOM 解析与文件封装

| 项目 | 许可证 | Star | 最近提交 | 语言 | 复用方式 | 兼容性 |
|---|---|---|---|---|---|---|
| [dcmjs-org/dcmjs](https://github.com/dcmjs-org/dcmjs) | MIT | 364 | 2026-12-10 | JavaScript | 参考 / devDependency 对照测试（12 个依赖） | 兼容 |
| [cornerstonejs/cornerstone](https://github.com/cornerstonejs/cornerstone) | MIT | 2103 | 2024-03-07 | JavaScript | 不可用（已标 Deprecated，仅渲染） | 兼容 |
| [cornerstonejs/cornerstone3D](https://github.com/cornerstonejs/cornerstone3D) | MIT | 1182 | 2026-12-28 | TypeScript | 仅参考（渲染方向，体积大） | 兼容 |
| [alexliam83/dicom-conversor](https://github.com/alexliam83/dicom-conversor) | MIT | 1 | 2026-07-16 | HTML（单文件，零依赖） | 参考（JPEG→SC 标签集） | 兼容 |
| [PantelisGeorgiadis/dcmjs-codecs](https://github.com/PantelisGeorgiadis/dcmjs-codecs) | MIT | 5 | 2026-04-17 | JavaScript | 仅参考（依赖 dcmjs） | 兼容 |

### 2.5 浏览器自动化 / CDP

| 项目 | 许可证 | Star | 最近提交 | 语言 | 复用方式 | 兼容性 |
|---|---|---|---|---|---|---|
| [puppeteer/puppeteer](https://github.com/puppeteer/puppeteer) | Apache-2.0 | 96012 | 2026-12-28 | TypeScript | 仅 devDependency / 参考 | 兼容（注意 NOTICE） |
| [microsoft/playwright](https://github.com/microsoft/playwright) | Apache-2.0 | 103771 | 2026-12-29 | TypeScript | 仅 devDependency / 参考 | 兼容（注意 NOTICE） |
| [cyrus-and/chrome-remote-interface](https://github.com/cyrus-and/chrome-remote-interface) | MIT | 4558 | 2026-02-09 | JavaScript | 参考（轻量 CDP 范本） | 兼容 |
| [hanyuana/dicom-cloud-exporter `src/cdp.js`](https://github.com/hanyuana/dicom-cloud-exporter/blob/main/src/cdp.js) | MIT | — | 2026-11-04 | JavaScript | 参考（极简 CDP，可移植） | 兼容 |

### 2.6 国密 / 加密

| 项目 | 许可证 | Star | 最近提交 | 语言 | 复用方式 | 兼容性 |
|---|---|---|---|---|---|---|
| [JuneAndGreen/sm-crypto](https://github.com/JuneAndGreen/sm-crypto) | MIT | 1165 | 2026-12-24 | JavaScript | **不可依赖（archived）**，仅参考算法 | 兼容 |
| [byte-fe/gm-crypto](https://github.com/byte-fe/gm-crypto) | MIT | 213 | 2023-10-26 | JavaScript | 仅参考（停更 >12 个月） | 兼容 |
| [pecliu/gm-crypt](https://github.com/pecliu/gm-crypt) | MIT | 38 | 2023-06-02 | JavaScript | 仅参考（停更 >12 个月） | 兼容 |

> 补充：**Node 22 内置 `node:crypto` 已覆盖 SM3/SM4**，实测通过（见 §3.6），这一类**一个依赖都不需要**。

---

## 3. 逐项目说明

### 3.1 云 PACS 分享链接导出类

**[hanyuana/dicom-cloud-exporter](https://github.com/hanyuana/dicom-cloud-exporter)**（MIT / 0★ / 2026-11-04 / JS）
解决什么：面对"分享链接免密进入 + `sessionStorage.authorization` 登录态 + 请求参数 SM4 加密（页面内 `SM4Util`，密钥来自 `/sm4/secret` 或 Vuex `staticKey`）"的国产云 PACS，用 CDP 开无头 Edge/Chrome，在页面里用页面自己的密钥调接口，把原始 DICOM 二进制拿下来。
我们能拿什么：整体架构几乎可以照抄——`src/browser.js`（找浏览器/启动/等 CDP 就绪）、`src/cdp.js`（极简 CDP 客户端）、`src/pacs.js`（页面内执行的取数脚本）、`discover/verify/doctor` 三件套（先探测平台、再下载、再自检 `DICM` magic）。`package.json` 的 `dependencies` 是 `{}`，`engines.node >= 22`，与本项目约束完全一致。
坑在哪：它只校验并原样写回 `DICM` 字节（`index.js:51`），**完全不生成 Part 10 头/meta 组**，所以"JPEG+元数据封装成 SC DICOM"这一块它帮不上；`pacs.js` 里硬编码了 `/PatientThumbnails/GetImageInfoBySeriesIds`、`/PatientImagePath2` 这类接口，换厂商就得改；0★、单人维护、无 CONTRIBUTING、README 明确"改 `index.js` 里两个 `script*` 函数就行"——它没做适配器抽象，正好是本项目要补的。

**[acshameless/ct-dicom-exporter](https://github.com/acshameless/ct-dicom-exporter)**（MIT / 0★ / 2026-12-26 / JavaScript）
解决什么：不是一个库，而是一个 **Agent Skill（`skills/cloud-pacs-adapt/SKILL.md`）**：给 Claude Code / Codex 之类本地 AI 编程工具用的"云胶片导出作业指导书"，宣称不依赖特定医院适配仓库，支持海纳医信、联影、复旦中山、TUI2 等。
我们能拿什么：最有价值的是它把"多厂商适配"写成了可执行的流程文档（如何探测平台、如何取分享链接参数、如何落地 `.dcm`）；配套 CLI 仓库是 Python，可作为行为对照。
坑在哪：**README 指向的 `acshameless/ct-dicom-exporter-cli` 用 GitHub API 查为 404（可能私有或改名，需核实）**；skill 本身 0★ 且依赖 AI 工具执行，不能当代码依赖；`bin/` 里安装脚本会写本机工具目录，不要照搬。

**[jundadu/ct-dicom-exporter](https://github.com/jundadu/ct-dicom-exporter)**（MIT / 0★ / 2026-12-20 / 语言标记 None，根目录有 `pyproject.toml` → Python）
解决什么：`ct.shameless.top` 同一条产品线的 CLI：`asyncio + aiohttp` 高并发导出 16-bit 无损 CT、断点续传、`ct-dicom info` 质量自检，**模块化 `BaseProvider` 架构**（README 明说"继承 BaseProvider 即可扩展"）。
我们能拿什么：**"Provider 基类 + 每厂商一个子类 + 医院登记表"的设计思路**与本项目 `registry/vendors.json` + `hosts.json` 直接对应，可以对照它的字段设计（域名、登录方式、分享链接形态、接口路径）。
坑在哪：Python，不能复用代码；Repository API 的 `language` 是 `null`（未识别），别被搜索结果的"None"误导；0★、极新、CI 只有 GitHub Actions 自动发版。

**[Kaciras/cloud-dicom-downloader](https://github.com/Kaciras/cloud-dicom-downloader)**（`NOASSERTION` → MIT + Commons Clause / 127★ / 2026-10-14 / Python）
解决什么：本项目最像的成熟同类：从在线报告页下载 CT/MRI 原始 DICOM，含多医院 crawler、断点续传；README 还列出"不提供原始文件"的厂商（锐珂 CareaStream、联众 eImage、东软睿影）——这份**厂商黑名单本身就有情报价值**。
坑在哪：**LICENSE 第一行是 "Commons Clause" License Condition v1.0**（MIT 基础上附加"不得销售/不得提供收费服务"），属于 source-available 而非 OSI 开源，**与本项目计划 MIT 冲突，禁止复制代码**；且 README 声明自 2025-10-26 起停止更新，并提到有医院专门针对它做反爬——这类项目要谨慎引用。

### 3.2 DICOMweb 客户端

**[dcmjs-org/dicomweb-client](https://github.com/dcmjs-org/dicomweb-client)**（MIT / 160★ / 2026-12-04 / JS，`dependencies` 为空）
解决什么：WADO-RS / QIDO-RS / STOW-RS 的标准 JS 客户端，OHIF 生态的事实标准，`src/` + `schema/` + `test/` + dcm4chee docker-compose（可本地起服务做联调）。
我们能拿什么：**本类里唯一"零依赖 + MIT + 近 12 个月活跃"的库**，可以直接进 `dependencies`，也可以只读它的 URL 拼装、multipart/related 解析、RetrieveMetadata 处理逻辑自己写（几十行核心）。
坑在哪：面向浏览器（XHR），Node 22 下要确认能否走原生 fetch/流式（需核实，见 §5 贡献路径）；根目录有 `LICENSE`、`changelog.md`，**无 `CONTRIBUTING.md` / `CODE_OF_CONDUCT.md`**；33 个 open issue，提 PR 前先开 issue。

**[ImagingDataCommons/dicomweb-client](https://github.com/ImagingDataCommons/dicomweb-client)**（MIT / 131★ / 2026-12-24 / Python）
解决什么：同协议的 Python 官方客户端（IDC 项目维护），文档把 WADO-RS/QIDO-RS 的边界条件写得很细。
我们能拿什么：**协议行为参考**——比如批量取实例、分帧 multipart 解析、错误码处理方式，跨语言对照读很有用。
坑在哪：Python，且它的"零依赖"目标与本项目不同；只能当规格书读。

**[Zaid-Safadi/dicom-webJS](https://github.com/Zaid-Safadi/dicom-webJS)**（MIT / 13★ / 2026-09-25）
解决什么：曾是一个 C#/.NET 的 DICOMweb 客户端（根目录有 `Demo.sln`、`DICOMwebJS/`、`dist/`），也提供 JS API 说明。
坑在哪：**仓库结构是 .NET 解决方案**，README 自称 JS client（搜索 API 标的语言是 TypeScript），实际对 Node 不可用；`package.json` 用 raw 拉取解析失败（"Extra data"），说明根 `package.json` 不是标准 JSON 或不是 JS 包——不要按 JS 库对待。

**[knopkem/dicomweb-pacs](https://github.com/knopkem/dicomweb-pacs)**（`NOASSERTION` / 127★ / 2026-03-22 / TS）
解决什么：SQLite 打底的 DICOMweb PACS（带 DIMSE 服务），可作为**本地联调/回放测试服务器**的候选。
坑在哪：许可证 `NOASSERTION`（需核实，根目录已确认有 LICENSE/README 但 API 无法识别），**未确认前不得复制代码**；它自身依赖 dcmjs/knopkem 生态，体积不小。

### 3.3 DIMSE（C-FIND/C-GET）

**[PantelisGeorgiadis/dcmjs-dimse](https://github.com/PantelisGeorgiadis/dcmjs-dimse)**（MIT / 89★ / 2026-11-24 / JS）
解决什么：Node 上最完整的 DIMSE 实现：README 明确列出 **C-ECHO、C-FIND、C-STORE、C-MOVE、C-GET、C-CANCEL、N-CREATE/ACTION/DELETE/EVENT-REPORT/GET/SET，SCU 与 SCP 全支持**。
我们能拿什么：**PDU/PDV 编解码、Association 状态机、C-GET 子操作处理**的实现范本——这些是最容易写错的部分；MIT 许可，移植需保留版权声明。
坑在哪：`dependencies` 有 8 个（`dcmjs`、`dcmjs-codecs`、`memorystream`、`smart-buffer`、`ts-mixer`、`async-event-emitter2`、两个 loglevel 插件），**与"零运行时依赖"直接冲突，不能当依赖**；根目录无 CONTRIBUTING。

**[OHIF/dicom-dimse](https://github.com/OHIF/dicom-dimse)**（MIT / 42★ / 最后提交 2018-09-17）
解决什么：更早的 JS DIMSE 库（dcmjs 的 Part 10 读写代码就源自它，dcmjs README 有记载）。
坑在哪：**8 年未更新，已过时**，只能当历史参考；新代码以 dcmjs-dimse 为准。

**[knopkem/dicom-dimse-native](https://github.com/knopkem/dicom-dimse-native)**（`NOASSERTION` / 59★ / 2026-03-22 / C）
解决什么：C 写的 Node 原生插件，包 DCMTK 之类，性能好。
坑在哪：**需要 node-gyp + 原生编译 + 预编译产物**，与"零依赖、单文件可分发"目标冲突；许可证未声明（需核实）；不可用。

### 3.4 DICOM 解析与 Part 10 封装

**[dcmjs-org/dcmjs](https://github.com/dcmjs-org/dcmjs)**（MIT / 364★ / 2026-12-10 / JS）
解决什么：JS 生态的 DICOM 事实标准：读写 Part 10 二进制（README 第 221 行："Bidirectional conversion to and from part 10 binary DICOM and DICOM standard JSON"）、DICOMweb JSON 互转、encapsulated 文档封装（`packages/encapsulated/encapsulate.js`、`encapsulatedPdf.js`）。
我们能拿什么：**Part 10 写入逻辑和标签字典的最佳对照实现**；可以把 `@dcmjs-org/dcmjs` 装成 **devDependency 做"我们写的 .dcm 能否被 dcmjs 正确读回"的黄金测试**，同时用 `dcmjs-codecs` 验证 JPEG 解码。
坑在哪：`package.json` 是 workspace 版本，`engines.node >= 22.13`，`dependencies` 12 个（babel runtime、pako、gl-matrix、ndarray、lodash.clonedeep、loglevel + 多个 workspace 包），**零依赖约束下不能进运行时**；根目录只有 `License.txt`、无 CONTRIBUTING/CoC；124 个 open issue，节奏偏慢。

**[cornerstonejs/cornerstone](https://github.com/cornerstonejs/cornerstone)**（MIT / 2103★ / 2024-03-07）
解决什么：老版渲染库，已在描述里标 `[Deprecated] Use Cornerstone3D Instead`、pushed_at 停在 2024-03-07。
结论：**只读参考，不要用**（不活跃 + 方向是渲染不是导出）。

**[cornerstonejs/cornerstone3D](https://github.com/cornerstonejs/cornerstone3D)**（MIT / 1182★ / 2026-12-28 / TS）
解决什么：现行渲染/图像加载栈（`@cornerstonejs/dicom-image-loader` 等），JPEG/JPEG2000 传输语法解码。
我们能拿什么：只有在"需要校验导出的 DICOM 能否被主流查看器打开"时才用得上（devDependency 或人工冒烟测试）。
坑在哪：体积大、依赖多，与"零依赖导出器"无关；不要为了渲染把它拉进来。

**[alexliam83/dicom-conversor](https://github.com/alexliam83/dicom-conversor)**（MIT / 1★ / 2026-07-16 / 单文件 HTML）
解决什么：**最贴近本项目的 JPEG→Secondary Capture 参考**：单文件、离线、零依赖，把 JPG/PNG/WEBP/BMP 转成 DICOM Secondary Capture 研究（`1.2.840.10008.5.1.4.1.1.7`），README 自称"Sin instalación. Sin servidor."。
我们能拿什么：SC 图像必须填的标签集、以及"浏览器里手工拼字节"的写法，可对照我们的写入器实现。
坑在哪：我抓了 `conversor_dicom.html`（48KB）做关键词检查：`DICM` 出现 1 次、`Secondary Capture` 3 次、SOP Class UID `1.2.840.10008.5.1.4.1.1.7` 1 次，但 **`TransferSyntaxUID` 与 `0002,0000` 字面量 0 次**——它大概率用数值/数组拼 group 0002，**meta 组是否完整需逐行核实**；1★、西班牙语注释，只能当参考不当依赖。

**[PantelisGeorgiadis/dcmjs-codecs](https://github.com/PantelisGeorgiadis/dcmjs-codecs)**（MIT / 5★ / 2026-04-17 / JS）
解决什么：基于 dcmjs 的 DICOM 编解码/转码（JPEG 序列 ↔ 未压缩）。
坑在哪：`dependencies` 含 `dcmjs` + loglevel，链式依赖重；只做参考。若我们只需"原样搬运 JPEG 比特流进 7FE0,0010 的 encapsulated OB"，**根本不需要解码**，用不上它。

### 3.5 浏览器自动化 / CDP

**[puppeteer/puppeteer](https://github.com/puppeteer/puppeteer)**（Apache-2.0 / 96012★ / 2026-12-28）
体积/依赖：安装即下 Chromium（数百 MB），运行时依赖一大串。可用于**我们自己的开发/端到端测试**（验证 CDP 交互），生产路径不要用。Apache-2.0 与 MIT 兼容，但若复制其代码需保留 NOTICE。

**[microsoft/playwright](https://github.com/microsoft/playwright)**（Apache-2.0 / 103771★ / 2026-12-29）
同上，且默认装三个浏览器内核，更重。仅 devDependency。

**[cyrus-and/chrome-remote-interface](https://github.com/cyrus-and/chrome-remote-interface)**（MIT / 4558★ / 2026-02-09 / JS）
解决什么：Node 下最常用的轻量 CDP 客户端，API 设计（`CDP({target})` → `session.send(method, params)`）值得照抄。
坑在哪：自身有运行时依赖（`commander`、`ws`），**不能进零依赖生产路径**；它的 WebSocket 客户端实现可作为"用 Node 内置 WebSocket（Node 22 已内置全局 `WebSocket`）重写"的参考。

**[hanyuana/dicom-cloud-exporter · src/cdp.js](https://github.com/hanyuana/dicom-cloud-exporter/blob/main/src/cdp.js)**（MIT）
解决什么：约百行的极简 CDP 客户端，只做"连上 target、Runtime.evaluate、收集 Network 响应"三件事，正是本项目要的粒度。
坑在哪：需要确认它用的是 Node 22 内置 `WebSocket` 还是自写帧解析（`src/` 未逐行审，**需核实**）；MIT 许可，移植时保留版权声明即可。

### 3.6 国密 / 加密

**结论先行：本项目不需要任何国密第三方库。** 2026-12-29 在本机实测（Node v22.23.3，内置 OpenSSL 3）：

```
crypto.getCiphers() 含: sm4, sm4-cbc, sm4-ecb, sm4-ctr, sm4-cfb, sm4-ofb
crypto.getHashes()  含: sm3, sm3WithRSAEncryption
crypto.getCurves()  含: SM2
实测 createCipheriv('sm4-cbc', 16B key, 16B iv) 加密成功（输出 16 字节）
实测 createHash('sm3').update('abc') 输出 66c7f0f462eeedd9…（与标准 SM3("abc") 首字节一致）
```

- **[JuneAndGreen/sm-crypto](https://github.com/JuneAndGreen/sm-crypto)**（MIT / 1165★ / 2026-12-24，**`archived: true`**）：纯 JS 国密库，历史最流行。**已归档**，不再维护；即使 MIT 可复制代码，也没有引入理由——`node:crypto` 已覆盖 SM3/SM4。
- **[byte-fe/gm-crypto](https://github.com/byte-fe/gm-crypto)**（MIT / 213★ / 2023-10-26）：纯 JS SM2/SM3/SM4，最后提交 2023 年，**停更 >12 个月**。仅参考 SM2 的密钥/签名编码方式。
- **[pecliu/gm-crypt](https://github.com/pecliu/gm-crypt)**（MIT / 38★ / 2023-06-02）：同类，更小，同样停更。
- **SM2 的现实边界**：Node 支持 `SM2` 曲线，但 `generateKeyPairSync('sm2')` 实测报 "unsupported key type"，只能走 `ec` + `namedCurve: 'SM2'`（**具体用法未实测，需核实**）。若某厂商用 SM2 加密会话密钥，再评估是否手写 SM2 加解密（仍可零依赖，用内置 ECDSA/ECDH 原语拼），不要为此引入库。
- **AES-CBC / HMAC / RSA**：全部用 `node:crypto`，实测 `aes-256-cbc` 可用，无需任何库。

---

## 4. 许可证合规清单

### 4.1 可以直接依赖 / 参考（MIT、Apache-2.0，均兼容本项目 MIT）

| 项目 | 允许做什么 | 条件 |
|---|---|---|
| [dcmjs-org/dicomweb-client](https://github.com/dcmjs-org/dicomweb-client)（MIT） | 直接进 `dependencies`；或移植代码 | 保留 LICENSE 与版权声明；包内声明来源 |
| [hanyuana/dicom-cloud-exporter](https://github.com/hanyuana/dicom-cloud-exporter)（MIT） | 移植 `src/cdp.js`、`browser.js`、`doctor/verify` 思路 | 文件头注明 "Based on hanyuana/dicom-cloud-exporter (MIT)"，随包附 MIT 全文 |
| [acshameless/ct-dicom-exporter](https://github.com/acshameless/ct-dicom-exporter)（MIT）、[jundadu/ct-dicom-exporter](https://github.com/jundadu/ct-dicom-exporter)（MIT） | 参考文档/架构，抄设计不抄代码 | 同上（若抄代码） |
| [dcmjs-org/dcmjs](https://github.com/dcmjs-org/dcmjs)（MIT） | devDependency 做黄金测试；移植写入器逻辑 | 同上 |
| [alexliam83/dicom-conversor](https://github.com/alexliam83/dicom-conversor)（MIT） | 参考 SC 标签集与封装写法 | 同上 |
| [PantelisGeorgiadis/dcmjs-dimse](https://github.com/PantelisGeorgiadis/dcmjs-dimse)（MIT） | 移植 PDU/Association 逻辑 | 同上；注意其上游 dcmjs MIT |
| [OHIF/dicom-dimse](https://github.com/OHIF/dicom-dimse)（MIT） | 历史参考 | 已停更，不建议抄 |
| [ImagingDataCommons/dicomweb-client](https://github.com/ImagingDataCommons/dicomweb-client)（MIT）、[dcmjs-codecs](https://github.com/PantelisGeorgiadis/dcmjs-codecs)（MIT） | 协议/算法参考 | — |
| [puppeteer/puppeteer](https://github.com/puppeteer/puppeteer)（Apache-2.0）、[microsoft/playwright](https://github.com/microsoft/playwright)（Apache-2.0） | 仅 devDependency 做测试 | 若复制代码需保留 NOTICE 与 Apache-2.0 全文 |
| [cyrus-and/chrome-remote-interface](https://github.com/cyrus-and/chrome-remote-interface)（MIT） | 参考 API 设计 | 保留声明 |
| [sm-crypto](https://github.com/JuneAndGreen/sm-crypto) / [gm-crypto](https://github.com/byte-fe/gm-crypto) / [gm-crypt](https://github.com/pecliu/gm-crypt)（均 MIT） | 仅算法参考 | 已归档/停更，不引入 |

### 4.2 明确不能用（复制代码进 MIT 项目会污染许可）

| 项目 | 原因 |
|---|---|
| [Kaciras/cloud-dicom-downloader](https://github.com/Kaciras/cloud-dicom-downloader) | `spdx_id` = `NOASSERTION`；LICENSE 实为 **MIT + Commons Clause**，附加"不得销售/不得以收费服务提供"条款，不是 OSI 开源，与 MIT 再分发不兼容。**只能读，不能抄**。 |
| [knopkem/dicomweb-pacs](https://github.com/knopkem/dicomweb-pacs)、[knopkem/dicom-dimse-native](https://github.com/knopkem/dicom-dimse-native) | `spdx_id` = `NOASSERTION`，许可未声明，"未声明 = 保留所有权利"，复制即侵权。用前必须去 issue 问作者或换实现。 |
| [Zaid-Safadi/dicom-webJS](https://github.com/Zaid-Safadi/dicom-webJS) | 许可是 MIT（无许可风险），但仓库是 .NET 解决方案，**技术上不适用**，不是合规问题。 |
| 任何 GPL-2.0/3.0、AGPL 项目 | 本次审计的候选中**未发现**；搜索关键词（cloud pacs export / dicom dimse / secondary capture / gm-crypt）命中的仓库均未出现 GPL/AGPL。后续新增候选时仍须先用 API 查 `license.spdx_id`。 |

### 4.3 许可证待核实清单（未确认前按"不能用"处理）

- `knopkem/*`（NOASSERTION）——已列上表。
- 任何 `spdx_id` 为 `null`/`NOASSERTION` 的新发现仓库：先查根目录 `LICENSE` 文件正文首行，仍不确定就写"需核实"进文档，**不要假设是 MIT**。

---

## 5. 贡献路径（值得提 PR 的项目）

判定标准：近 12 个月活跃 + 有 CONTRIBUTING + 我们的需求正好是它的空缺。
**重要事实：本次检查的 7 个重点仓库（dicomweb-client、dcmjs、dcmjs-dimse、hanyuana、acshameless、dicom-webJS、Kaciras）根目录均无 `CONTRIBUTING.md` 或 `CODE_OF_CONDUCT.md`**（`dcmjs`/`dicomweb-client`/`dcmjs-dimse` 有 `.github/` 目录，里面是否有 PR 模板需核实）。因此"有 CONTRIBUTING"这一条普遍不满足，提 PR 前一律先开 issue 问维护者意愿。

| 项目 | 活跃 | 我们的空缺是否正是它的空缺 | 建议 |
|---|---|---|---|
| [dcmjs-org/dcmjs](https://github.com/dcmjs-org/dcmjs) | ✅ 2026-12-10 | ✅ `packages/encapsulated/` 只有 `encapsulate.js` + `encapsulatedPdf.js`，**没有 JPEG→Secondary Capture 的 encapsulateJpeg** | **最值得提**：新增 `packages/encapsulated/encapsulateJpeg.ts`（8-bit/12-bit JPEG → `1.2.840.10008.5.1.4.1.1.7`，`7FE0,0010` 用 encapsulated OB + Basic Offset Table + 隐式/显式 VR 两种写法），附 test 用 dcm4chee 回读。先开 issue 附设计。 |
| [dcmjs-org/dicomweb-client](https://github.com/dcmjs-org/dicomweb-client) | ✅ 2026-12-04 | ⚠️ 需确认：Node 22 下的原生 fetch / WADO-RS 流式读取是否已支持（它偏浏览器 XHR，33 个 open issue） | 若确认不支持，提"Node 22 native fetch + streaming retrieve"PR；否则不提，自己写薄封装。 |
| [hanyuana/dicom-cloud-exporter](https://github.com/hanyuana/dicom-cloud-exporter) | ✅ 2026-11-04 | ✅ 它只落盘原始字节，没有 Part 10 封装、没有适配器抽象 | 提 issue 建议："把 `pacs.js` 抽成 vendor adapter 接口 + 增加 Part 10 输出（小体积 SC 封装）"，附本项目 `docs/10-adapter-interface.md` 的接口草案。0★ 仓库，合并意愿需核实。 |
| [PantelisGeorgiadis/dcmjs-dimse](https://github.com/PantelisGeorgiadis/dcmjs-dimse) | ✅ 2026-11-24 | ❌ 它要 dcmjs，我们零依赖，改造面太大 | 不提 PR；只在其 issue 区问"是否有计划拆分出无依赖 core"（可选）。 |
| [acshameless/ct-dicom-exporter](https://github.com/acshameless/ct-dicom-exporter) / [jundadu/ct-dicom-exporter](https://github.com/jundadu/ct-dicom-exporter) | ✅ 2026-12 | ⚠️ Python 产品线，Node 侧空缺但人家可能不要 | 提 issue 对齐"Provider 基类字段"即可，价值低。 |
| [OHIF/dicom-dimse](https://github.com/OHIF/dicom-dimse) / [cornerstonejs/cornerstone](https://github.com/cornerstonejs/cornerstone) | ❌ 2018 / 2024 | — | 不提（停更/已废弃）。 |

**贡献节奏建议**：本次审计结论是"自己写核心 + 只对 dcmjs 做一处真正的上游贡献"。不要为了"看起来活跃"同时开 4 个 PR——0★ 项目（hanyuana/acshameless/jundadu）的合并概率与维护者响应都未知，先把它们当参考资料用。

---

## 6. 结论：哪些必须我们自己写（及理由）

| 模块 | 决定 | 理由 |
|---|---|---|
| **Part 10 写入器**（preamble + DICM + group 0002 + 数据集 + JPEG 封装为 SC） | **自己写**（约 300–500 行） | 没有任何 JS 库在"零运行时依赖"前提下能写 Part 10：dcmjs 带 12 个依赖、dcmjs-dimse 带 8 个、dcmjs-codecs 链式依赖 dcmjs。且需求很窄（只在 1.2.840.10008.5.1.4.1.1.7 + 少量 transfer syntax 之间），引入通用库是反向负担。参考：dcmjs 的写入逻辑、dicom-conversor 的 SC 标签集、DICOM PS3.10/PS3.5。 |
| **JPEG→SC 封装（不是转码）** | **自己写** | 我们只搬运原始 JPEG 比特流进 encapsulated OB，不做像素解码/重编码，dcmjs-codecs 这类"转码"库完全用不上。要处理的是 Basic Offset Table、奇数字节 padding、`(0008,0016)=1.2.840.10008.5.1.4.1.1.7`、`PhotometricInterpretation`、`SamplesPerPixel`、`PlanarConfiguration`、`LossyImageCompression`（PS3.5 要求 lossy 时填）。 |
| **极简 CDP 客户端** | **自己写** | Node 22 自带全局 `WebSocket`，核心只要 `Target.getTargets`/`attachToTarget`/`Page.navigate`/`Runtime.evaluate`/`Network.enable`+响应体收集，约 150–300 行。puppeteer/playwright 的数百 MB 依赖不可接受；chrome-remote-interface 本身带 `ws` 依赖。参考 hanyuana `src/cdp.js`（MIT，注意署名）。 |
| **DIMSE C-FIND / C-GET（最小集）** | **自己写**（或按需后置） | dcmjs-dimse 是唯一可用实现但依赖 8 个包，违反零依赖；原生插件需编译。若近期只做"网页查看器 + DICOMweb"两个来源，DIMSE 可延后到 v0.3，届时参考 dcmjs-dimse 的 PDU/PDV 与 Association 状态机（MIT，移植署名）。 |
| **DICOMweb 客户端** | **优先直接用 `dcmjs-org/dicomweb-client`**，若它与"零依赖"冲突则只抄 URL/multipart 逻辑 | 它是本次唯一满足 MIT + 零运行时依赖 + 活跃 的库（`dependencies: {}`）。建议先在 `devDependencies` 里跑通 PACS 联调，再决定是否进 `dependencies`。 |
| **国密 SM3/SM4** | **`node:crypto` 直接用，零库** | 实测 Node 22.23.3 内置 `sm4-cbc/ecb/ctr/cfb/ofb` 与 `sm3` 可用；sm-crypto 已 archived，gm-crypto/gm-crypt 停更两年。SM2 若用得上，走 `ec` + `namedCurve:'SM2'`（用前实测）。 |
| **AES-CBC/HMAC/RSA** | **`node:crypto`** | 实测 `aes-256-cbc` 可用，本就是零依赖标准路径。 |
| **浏览器自动化运行时** | **自己写 CDP，不引入 puppeteer/playwright** | 二者 Apache-2.0 许可兼容，但安装体积与依赖树与项目定位冲突；它们只进 devDependencies 做回归测试。 |
| **测试黄金对照** | 用 `@dcmjs-org/dcmjs` + `dcmjs-codecs` + `dicomweb-client` 当 devDependencies | 我们的写入器产出的 `.dcm` 用 dcmjs 读回逐标签比对，是成本最低的正确性保险。 |

### 未核实 / 风险清单（写文档时必须标，不许猜）

1. `acshameless/ct-dicom-exporter-cli`（README 指向的配套 CLI）GitHub API 返回 **404**——可能私有或改名，**需核实**。
2. `Zaid-Safadi/dicom-webJS` 的 `package.json` 无法解析（`Extra data`），根目录含 `Demo.sln`，真实技术栈**需核实**（大概率是 .NET）。
3. `alexliam83/dicom-conversor` 的 `conversor_dicom.html` 中未找到 `TransferSyntaxUID` / `0002,0000` 字面量，其 **group 0002 meta 是否完整需逐行核实**；只当标签集参考。
4. `knopkem/dicomweb-pacs`、`knopkem/dicom-dimse-native` 许可证 **`NOASSERTION`**，用前必须联系作者。
5. Node 的 **SM2** 实际用法（`ec` + `namedCurve:'SM2'` 签名/加密）未实测，**需核实**；`generateKeyPairSync('sm2')` 实测不支持。
6. `dcmjs` / `dicomweb-client` / `dcmjs-dimse` 的 `.github/` 目录内容（PR 模板、CI 要求）未展开，提 PR 前需核实。
