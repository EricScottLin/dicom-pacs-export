# eFilm 适配器端到端跑通 数百张

**优先级**：P0 · 首个真实平台验证
**编号**：#0003

`src/vendors/efilm-2.0/` 已写好，但没在真实平台上跑过完整流水线。
YYYY-MM-DD 用一次性脚本实测过：8 序列 / 数百张影像 + 数百条层信息，JPEG 封装成 DICOM 后
pydicom 可正常解码。现在要把一次性脚本收敛成适配器。

- [ ] 拿到 6 个序列的 seriesUid（查看器缩略图 `data-seriesuid`）
- [ ] 逐序列预取，按 sopInstanceUid 配对层信息
- [ ] 去重后图像数 == 元数据数（实测 814→806）
- [ ] 输出的 .dcm 能被 pydicom 读取且 pixel_array 可解
- [ ] 记录实测报告：序列数、张数、耗时、失败率

---

## YYYY-MM-DD 进展与新发现

**已完成**（CDP 层合入后实测）：
- `open()` 成功：识别 6 个序列，拿到真实 `data-seriesuid`
- `discover()` 成功：6 个序列，seriesUid 完整
- `acquire()` 能取到合法 JPEG（58KB/帧），`getInfo` 解密成功、元数据字段正确
  （imagePositionPatient、pixelSpacing、sliceThickness、windowCenter/Width 都对）
- JPEG + 元数据 → DICOM 封装成功，`verifyDicom` 通过、无 warnings

**核心未解决问题：截获范围没有按序列隔离**

目标序列缩略图/面板显示 N 张，实际截获远多于实际层数，且解码出的元数据里出现
其他序列的编号（与目标序列不符）。原因是**查看器会并发预取相邻序列**，
而 `getJpeg` 的请求体是加密的，无法从中读出 seriesUid 来过滤。

影响：预取池里混入别的序列的影像，按序配对因此不可靠。

**候选修复方向**

1. **用当前帧号关联**：每次滚动后读 `.current-frames`（`IM:n/N`），新出现的影像即第 n 张。
   这是最可靠的做法，因为面板显示的是"查看器正在展示哪一张"。
2. **按元数据反查**：`getInfo` 解密后带 `seriesInstanceUid`，用它给相邻的 `getJpeg` 打标；
   需要先确定两条流的稳定对应关系（实测 309 jpeg vs 121 info，不是 1:1，需排查原因）。
3. **隔离加载**：切序列前 reset，并等网络静默后再滚动，减少并发预取污染。

**新增验收标准**
- [ ] 单序列捕获帧数与其真实层数一致（误差 ≤ 1）
- [ ] 解码出的元数据 100% 属于目标 seriesInstanceUid
- [ ] 混入时抛错或标记 `scopingSuspected`，不静默产出
