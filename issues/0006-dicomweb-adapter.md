# DICOMweb 适配器（QIDO-RS + WADO-RS）

**优先级**：P1 · 标准路径，文档齐全
**编号**：#0006

**依赖结论（已核实）**：[`dcmjs-org/dicomweb-client`](https://github.com/dcmjs-org/dicomweb-client)
是审计中**唯一** MIT 且运行时 `dependencies` 为空的 DICOM 库（160★，2026-12 仍在更新）。
可以直接进 `dependencies`，或只借鉴其 URL 构造与 `multipart/related` 解析。

- [ ] QIDO-RS 枚举 studies / series / instances
- [ ] WADO-RS 取帧，正确剥 `multipart/related` 边界
- [ ] 支持 bearer / basic 两种认证
- [ ] 与 Orthanc 本地实例联调
- [ ] 明确：标准 DICOMweb 拿到的就是原始 DICOM，`outputQuality = original-dicom`
