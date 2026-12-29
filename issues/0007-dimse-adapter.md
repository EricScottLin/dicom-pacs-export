# DIMSE 适配器（C-FIND / C-GET）

**优先级**：P2 · 推迟到 v0.3
**编号**：#0007

覆盖医院开放 104/11112 端口并授权 AE Title 的传统 PACS。

**依赖结论（已核实）**：Node 侧的 DIMSE 库都不理想——`dcmjs-dimse` 带 8 个依赖，
部分还需要原生插件编译；`dcmjs-codecs` 又依赖 dcmjs。与"零运行时依赖"目标冲突。

**建议**：v0.3 之前只做「网页查看器 + DICOMweb」，DIMSE 放到后面，或考虑
以独立可选包（optionalDependencies / 单独命令）的形式提供，不拖累主包。

- [ ] 先决定：内置实现 / 可选依赖 / 独立子包
- [ ] C-ECHO 连通性检查
- [ ] C-FIND 枚举 study / series
- [ ] C-GET 取实例
- [ ] 要求用户显式提供 AE Title / 主机 / 端口，不做猜测
