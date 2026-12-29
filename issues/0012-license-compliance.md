# 依赖与许可证合规

**优先级**：P0 · 合并前必须完成
**编号**：#0012

审计结果见 [`docs/60-reference-projects.md`](../docs/60-reference-projects.md)（YYYY-MM-DD 实查 GitHub API）。

## 结论

| 项目 | 许可证 | 结论 |
|---|---|---|
| [dcmjs-org/dicomweb-client](https://github.com/dcmjs-org/dicomweb-client) | MIT，零运行时依赖 | ✅ 可作依赖 |
| [hanyuana/dicom-cloud-exporter](https://github.com/hanyuana/dicom-cloud-exporter) | MIT | ✅ 可移植，需署名 |
| [alexliam83/dicom-conversor](https://github.com/alexliam83/dicom-conversor) | MIT | ✅ 可参考 JPEG→SC 写法 |
| [dcmjs-org/dcmjs](https://github.com/dcmjs-org/dcmjs) | MIT | ✅ 可作 devDependency 交叉校验 |
| [Kaciras/cloud-dicom-downloader](https://github.com/Kaciras/cloud-dicom-downloader) | **MIT + Commons Clause**（GitHub 标 NOASSERTION） | ❌ 非 OSI 开源，禁止复制代码 |
| `knopkem/*` 两个库 | NOASSERTION | ❌ 许可未声明，不得使用 |
| 国密（SM4/SM3/SM2） | Node 内置 | ✅ 零依赖，无需第三方库 |

## 任务

- [ ] 汇总所有拟采用依赖的 spdx_id，落到 `docs/` 或 `THIRD_PARTY.md`
- [ ] GPL / AGPL / Commons Clause 一律不进入代码；作阅读参考也要在文档注明
- [ ] 改编他人代码必须在文件头写明来源仓库、作者、许可证
- [ ] 根目录 LICENSE 与实际一致（MIT）
- [ ] CI 加 license 检查

## 提醒

`Kaciras/cloud-dicom-downloader` 是最像的 Python 同类（127★），但它的 LICENSE 带
Commons Clause —— **看起来像 MIT，实际禁止商业使用**。这类"伪 MIT"最容易误用，
要专门在贡献指南里点名。
