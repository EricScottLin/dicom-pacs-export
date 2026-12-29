# 待办清单

已全部提交到 GitHub：[EricScottLin/dicom-pacs-export issues](https://github.com/EricScottLin/dicom-pacs-export/issues)

顺序按优先级：P0 先做，未完成的 P0 会阻塞后面所有真实下载。

| 本地 | GitHub | 标题 | 优先级 |
|---|---|---|---|
| #0001 | [#1](https://github.com/EricScottLin/dicom-pacs-export/issues/1) | [实现 core 流水线编排](./0001-core-pipeline.md) | P0 |
| #0002 | [#2](https://github.com/EricScottLin/dicom-pacs-export/issues/2) | [浏览器 CDP 层与 capture/ui 注入](./0002-cdp-layer.md) | P0 |
| #0003 | [#3](https://github.com/EricScottLin/dicom-pacs-export/issues/3) | [eFilm 适配器端到端跑通 数百张](./0003-efilm-e2e.md) | P0 |
| #0004 | [#4](https://github.com/EricScottLin/dicom-pacs-export/issues/4) | [验证 wrapped-key 是否跨厂商通用](./0004-wrapped-key-multi-vendor.md) | P1 |
| #0005 | [#5](https://github.com/EricScottLin/dicom-pacs-export/issues/5) | [移植 sm4-vue 适配器](./0005-sm4-vue-adapter.md) | P1 |
| #0006 | [#6](https://github.com/EricScottLin/dicom-pacs-export/issues/6) | [DICOMweb 适配器（QIDO-RS + WADO-RS）](./0006-dicomweb-adapter.md) | P1 |
| #0007 | [#7](https://github.com/EricScottLin/dicom-pacs-export/issues/7) | [DIMSE 适配器（C-FIND / C-GET）](./0007-dimse-adapter.md) | P2 |
| #0008 | [#8](https://github.com/EricScottLin/dicom-pacs-export/issues/8) | [doctor --report 脱敏指纹](./0008-fingerprint-report.md) | P0 |
| #0009 | [#9](https://github.com/EricScottLin/dicom-pacs-export/issues/9) | [录制回放与 fixture 分级](./0009-record-replay.md) | P1 |
| #0010 | [#10](https://github.com/EricScottLin/dicom-pacs-export/issues/10) | [断点续传与完整性校验](./0010-resume-verify.md) | P1 |
| #0011 | [#11](https://github.com/EricScottLin/dicom-pacs-export/issues/11) | [CLI download 命令](./0011-cli-download.md) | P1 |
| #0012 | [#12](https://github.com/EricScottLin/dicom-pacs-export/issues/12) | [依赖与许可证合规](./0012-license-compliance.md) | P0 |
| #0013 | [#13](https://github.com/EricScottLin/dicom-pacs-export/issues/13) | [向上游提交 PR：dcmjs 缺 JPEG→SC](./0013-upstream-pr.md) | P2 |

---

## 依赖关系

```
0001 core-pipeline ──┬─▶ 0003 efilm-e2e ──▶ 0005 sm4-vue
                     ├─▶ 0002 cdp-layer ─┘
                     ├─▶ 0010 resume-verify
                     └─▶ 0011 cli-download

0008 fingerprint ──▶ 0009 record-replay
0004 wrapped-key ──▶ (决定通用化收益)
0013 upstream-pr ──▶ 独立，社区侧推进

0012 license-compliance 与代码并行，合并前必须闭环
```

## 研究任务（可并行，派给其他 agent）

详见 [docs/research/README.md](../docs/research/README.md)。每个 issue 自包含，可直接派。

| 编号 | Issue | 任务 | 交付文件 |
|---|---|---|---|
| R01 | [#14](https://github.com/EricScottLin/dicom-pacs-export/issues/14) | 研究：国内影像厂商谱系与产品矩阵 | `docs/research/vendors.md` |
| R02 | [#15](https://github.com/EricScottLin/dicom-pacs-export/issues/15) | 研究：网页影像查看器技术指纹库 | `docs/research/viewer-fingerprints.md` |
| R03 | [#16](https://github.com/EricScottLin/dicom-pacs-export/issues/16) | 研究：eFilm / adicomview 厂商溯源 | `docs/research/efilm-origin.md` |
| R04 | [#17](https://github.com/EricScottLin/dicom-pacs-export/issues/17) | 研究：「医院 → 厂商」映射的公开数据源 | `docs/research/procurement-sources.md` |
| R05 | [#18](https://github.com/EricScottLin/dicom-pacs-export/issues/18) | 研究：同类开源项目扩展扫描 | `docs/research/prior-art.md` |
| R06 | [#19](https://github.com/EricScottLin/dicom-pacs-export/issues/19) | 研究：查看器并发预取导致的序列混淆如何解决 | `docs/research/series-scoping.md` |
| R07 | [#20](https://github.com/EricScottLin/dicom-pacs-export/issues/20) | 研究：DICOM 封装的多工具兼容性验证 | `docs/research/dicom-compat.md` |
| R08 | [#21](https://github.com/EricScottLin/dicom-pacs-export/issues/21) | 研究：DICOMweb 与 DIMSE 生态现状 | `docs/research/dicomweb-dimse.md` |
| R09 | [#22](https://github.com/EricScottLin/dicom-pacs-export/issues/22) | 研究：个人健康数据导出的合规边界 | `docs/research/compliance.md` |

**R06（#19）是当前唯一卡点**：序列混淆不解决，#3 无法闭环。
