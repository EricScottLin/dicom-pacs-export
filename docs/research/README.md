# 研究任务分工图

这些任务**互不依赖**，可以同时派给多个 agent。每个 GitHub issue 都是自包含的：
目标、要回答的问题、交付物路径、完成标准、约束，都在里面。

从 [#14 起](https://github.com/EricScottLin/dicom-pacs-export/issues?q=is%3Aissue+label%3Aresearch) 都是研究任务。

## 任务总表

| 编号 | Issue | 任务 | 交付文件 | 解锁 | 优先级 |
|---|---|---|---|---|---|
| R01 | [#14](https://github.com/EricScottLin/dicom-pacs-export/issues/14) | 国内影像厂商谱系与产品矩阵 | `docs/research/vendors.md` | 适配器优先级 | P1 |
| R02 | [#15](https://github.com/EricScottLin/dicom-pacs-export/issues/15) | 网页查看器技术指纹库 | `docs/research/viewer-fingerprints.md` | #4 指纹归类 | P1 |
| R03 | [#16](https://github.com/EricScottLin/dicom-pacs-export/issues/16) | eFilm / adicomview 厂商溯源 | `docs/research/efilm-origin.md` | eFilm 适配器范围 | P2 |
| R04 | [#17](https://github.com/EricScottLin/dicom-pacs-export/issues/17) | 医院→厂商映射的公开数据源 | `docs/research/procurement-sources.md` | 登记表扩充 | P2 |
| R05 | [#18](https://github.com/EricScottLin/dicom-pacs-export/issues/18) | 同类开源项目扩展扫描 | `docs/research/prior-art.md` | 避免重造轮子 / 许可证风险 | P1 |
| **R06** | [#19](https://github.com/EricScottLin/dicom-pacs-export/issues/19) | **序列混淆如何解决** | `docs/research/series-scoping.md` | **#3 端到端（卡点）** | **P0** |
| R07 | [#20](https://github.com/EricScottLin/dicom-pacs-export/issues/20) | DICOM 封装多工具兼容性验证 | `docs/research/dicom-compat.md` | #3 产出质量 | P1 |
| R08 | [#21](https://github.com/EricScottLin/dicom-pacs-export/issues/21) | DICOMweb / DIMSE 生态现状 | `docs/research/dicomweb-dimse.md` | #6 / #7 选型 | P1 |
| R09 | [#22](https://github.com/EricScottLin/dicom-pacs-export/issues/22) | 个人健康数据导出的合规边界 | `docs/research/compliance.md` | README / 贡献指南修订 | P2 |

## 最关键的一条

**R06（#19）是唯一真正卡住项目的任务。**

目前 eFilm 适配器的 `open / discover / acquire / 元数据解密 / DICOM 封装` 都实测通过了，
但截获到的影像**混入了非目标序列**（目标 46 张，实际 309 帧，元数据里出现别的序列编号）。
查看器会并发预取相邻序列，而 `getJpeg` 请求体是加密的，没法从中读 seriesUid 过滤。

这条不解决，#3 就无法闭环，下载出来的数据也不可信。**建议优先派这一个。**

## 研究 → 开发 的依赖关系

```
R06 序列混淆 ──────────────▶ #3 eFilm 端到端 ──▶ #5 sm4-vue 移植
                                    │
R07 DICOM 兼容性 ────────────────────┘（决定产出质量是否可交付）

R02 指纹库 ──▶ #4 wrapped-key 是否跨厂商通用 ──▶ 通用解码器收益评估

R01 厂商谱系 ──┐
R05 同类项目 ──┼──▶ 适配器优先级排序
R03 溯源    ──┘

R08 DICOMweb/DIMSE 生态 ──▶ #6 DICOMweb 适配器 / #7 DIMSE 适配器

R04 招投标数据源 ──▶ 登记表 registry/hosts.json 扩充

R09 合规边界 ──▶ README「合规边界」+ docs/30 贡献指南修订
```

## 派给 agent 的统一约束（务必写进任务里）

- **不得收集、不得输出任何具体医院的名称或域名**。研究结论只描述产品族与方案特征
- 不得访问、试探任何真实医院系统；不得使用任何真实分享链接发请求
- 不得出现患者信息、影像、UID、检查日期、精确张数
- 查不到就写「未找到公开资料」，不要编造

详见 [PRIVACY.md](../../PRIVACY.md)。

## 派给 agent 的说明

直接用 GitHub issue 的内容，不需要额外补充上下文。建议在任务里强调三件事：

1. **只写自己那个交付文件**，不要动 `src/`、`test/`、`registry/`、`docs/` 以外的现有文件
2. **查不到就写"未找到公开资料"**，不要编造厂商、许可证、份额数字
3. **不带任何真实患者信息、真实分享链接、真实医院系统请求**

每个任务的完成标准里都写了最低数量要求（如 R01 要求 ≥20 家、R05 要求 ≥15 个项目），
验收时按 checkbox 逐条核。

## 交付后怎么合

研究任务只产出 `docs/research/*.md`，不碰代码，所以：

- 各 agent 可以各自开分支，互不冲突
- 合并顺序无所谓
- 合进来之后，再由开发侧根据结论去改 `src/` 和 `registry/`

## 现有的研究基础

已完成的参考项目审计在 [docs/60-reference-projects.md](../60-reference-projects.md)，
R05 / R08 应该从它开始，不要重复已经查过的 7 个项目。

厂商与技术指纹的初步梳理在 [docs/40-vendor-landscape.md](../40-vendor-landscape.md)，
R01 / R02 应该以它为起点补充，而不是从零开始。
