# 第三方参考与许可证

本项目的代码以 MIT 发布。这里记录**读过、参考过、移植过**的外部项目，以及它们各自的许可证。

规则（见 [PRIVACY.md](PRIVACY.md) 与 `docs/30-contribution-guide.md`）：

- **可以复制/移植**：MIT、ISC、Apache-2.0、BSD-2/3、0BSD、Unlicense —— 必须在文件头写明来源
- **只能读代码、不能复制**：MPL-2.0、LGPL（文件级隔离可，需说明条件）
- **禁止复制**：GPL-2.0/3.0、AGPL、以及带 Commons Clause 等附加限制的"伪 MIT"

## 运行时依赖

**当前为零。**

`package.json` 的 `dependencies` 为空，`npm run check` 会校验这一点。
浏览器自动化走 Node 22 内置 `WebSocket` + 手写 CDP 客户端，不引 puppeteer/playwright；
加密走 `node:crypto`（含内置 SM4/SM3/SM2），不引 sm-crypto 等库；
DICOM 封装是手写的 Part 10 写入器。

## 参考过的项目

详见审计报告 [docs/60-reference-projects.md](docs/60-reference-projects.md)（2026-12-29 实查 GitHub API）。

| 项目 | 许可证 | 与本项目的关系 | 是否移植代码 |
|---|---|---|---|
| [hanyuana/dicom-cloud-exporter](https://github.com/hanyuana/dicom-cloud-exporter) | MIT | 同题工具，SM4 云 PACS 导出；CDP 复用登录态的思路参考自它 | 思路参考，未复制代码 |
| [dcmjs-org/dicomweb-client](https://github.com/dcmjs-org/dicomweb-client) | MIT | DICOMweb 客户端；`multipart/related` 处理思路参考 | 思路参考，未复制代码 |
| [dcmjs-org/dcmjs](https://github.com/dcmjs-org/dcmjs) | MIT | DICOM 解析；本项目**没有**用它，只参考了数据结构理解 | 否 |
| [alexliam83/dicom-conversor](https://github.com/alexliam83/dicom-conversor) | MIT | 单文件 JPEG→Secondary Capture 参考 | 思路参考，未复制代码 |
| [Kaciras/cloud-dicom-downloader](https://github.com/Kaciras/cloud-dicom-downloader) | **MIT + Commons Clause**（GitHub 标 `NOASSERTION`） | 同类 Python 工具 | **禁止复制**（非 OSI 开源，禁止商业使用） |
| `knopkem/*`（两个库） | `NOASSERTION` | DICOM 相关 | **禁止使用**（许可未声明） |
| [puppeteer](https://github.com/puppeteer/puppeteer) / [playwright](https://github.com/microsoft/playwright) | Apache-2.0 | 浏览器自动化 | **未使用**（体积与依赖考虑） |
| [sm-crypto](https://github.com/JuneAndGreen/sm-crypto) | MIT（仓库已 archived） | 国密 | **未使用**（Node 内置 SM4/SM3/SM2） |
| [gm-crypt](https://github.com/guiyunweb/gm-crypt) | 未核实 | 国密 | **未使用**（2023 年后未更新） |

## DICOM 标准 UID

代码与文档中出现的 `1.2.840.10008.*` 是 DICOM 标准定义的 UID（SOP Class、Transfer Syntax），
属于公开标准常量，不是任何机构或患者的标识。

本项目自定义实现标识使用私有号段 `1.2.826.0.1.3680043.10.1337.*`。

## 如何检查

```bash
npm run check          # = lint:privacy + license-check + test
npm run license-check
```

`scripts/license-check.js` 校验：

1. 运行时依赖为空（或全部在白名单内）
2. 根目录 `LICENSE` 存在且为 MIT
3. 移植/改编自他人的适配器文件，文件头必须有来源与许可证声明
4. 源码里不出现 GPL/AGPL/Commons Clause 的许可证文本

## 如果你要引入新依赖

1. 先看 [docs/60-reference-projects.md](docs/60-reference-projects.md) 是否已有结论
2. 用 GitHub API 核实 `license.spdx_id`，**不要凭记忆**
3. 加进本文件表格，写明用途与是否复制代码
4. 跑 `npm run check`
