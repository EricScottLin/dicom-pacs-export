# DICOM 兼容性验证

本项目手写 Part 10 写入器（`src/dcm/build.js`），因此必须用**多个独立工具**验证产物，
不能只信自己写的东西。

## 1. 已验证的工具

| 工具 | 版本 | 用途 | 结果 |
|---|---|---|---|
| **dcmtk** `dcmdump` | 3.6.6 | 逐标签解析、结构告警 | ✅ 零警告 |
| **dcmtk** `dcmconv` | 3.6.6 | 读入后重新编码（最严格的结构校验） | ✅ 通过 |
| **pydicom** | 3.0.2 + numpy + pillow | 读标签、解码封装像素 | ✅ 全部可解码 |

**未验证（需人工）**：Weasis、3D Slicer、RadiAnt、Horos。
这些是桌面阅片软件，无法在 CI 里自动化。欢迎使用者反馈。

## 2. 实测中发现的真实问题

### 2.1 封装像素数据的 Item Length 必须是偶数

dcmtk 对**约半数**文件报：

```
W: DcmSequenceOfItems: Length of item in sequence PixelData (7fe0,0010) is odd
```

原因：源 JPEG 码流长度有一半是奇数，而 DICOM PS3.5 要求封装像素数据的
每个 Item Length 为偶数。

修复：奇数时在 EOI 之后补一个 `0x00` 字节（解码器会忽略，**不改写码流本身**）。
修复后 dcmtk 零警告，pydicom 仍能正常解码像素。

实现上通过 `flags.paddedFragment` 上报，由 pipeline 聚合成一条警告，
避免对同一序列逐帧刷屏。

### 2.2 `Manufacturer` 的语义

初版把源设备厂商（如 CT 机厂家）写进 `(0008,0070) Manufacturer`。
但产物是我们生成的 Secondary Capture，`Manufacturer` 应指**创建者**。

修复：

- `(0008,0070) Manufacturer` = `dicom-pacs-export`
- 源设备厂商移入私有标签 `(0099,1005)`，保留可追溯性
- `ImageType = DERIVED\SECONDARY` 与 `ImageComments` 已标明是渲染图、不可用于定量

### 2.3 补显式 `NumberOfFrames`

单帧对象也显式写 `(0028,0008) NumberOfFrames = 1`，避免部分阅读器自行推断。

## 3. 完整校验清单

一次全量校验应覆盖：

```bash
# 1) dcmtk：结构与标签
find <out> -name '*.dcm' > /tmp/list.txt
xargs -a /tmp/list.txt dcmdump > /dev/null 2>/tmp/err.log
wc -l < /tmp/err.log        # 期望 0

# 2) dcmtk：往返编码
dcmconv <某个>.dcm /tmp/roundtrip.dcm

# 3) pydicom：解码 + 空间一致性
#    见下节脚本要点
```

pydicom 侧要验的不只是"能读"，还有**空间一致性**：

1. 每个序列的帧数是否等于接口给出的层数
2. `imagePositionPatient` 在层法向量（`imageOrientationPatient` 行列叉积）上的投影
   是否**全部唯一**且**随文件名单调递增**
3. 相邻层间距是否与 `sliceThickness` / 标称值吻合
4. 每个序列内部 `SeriesInstanceUID` 是否唯一（跨序列不能重复）
5. `pixel_array` 是否可解码

第 2、4 项曾抓到过真实 bug（批量缓存跨序列共享导致影像串序列），值得固定下来。

## 4. 已通过的验证结果

最近一次全量导出（8 个序列、数百帧）：

- dcmtk：**0 警告**
- `dcmconv` 往返：通过
- pydicom：全部可解码
- 每个序列：层面唯一、单调递增、`SeriesInstanceUID` 唯一
- 层间距：5mm 序列实测 5.00；薄层序列实测 0.62–0.63
- 唯一警告来自剂量报告类序列（本就没有 `PixelSpacing` / `ImagePositionPatient`），属预期

## 5. 仍未覆盖的

| 项 | 说明 |
|---|---|
| 桌面阅片软件 | Weasis / 3D Slicer / RadiAnt / Horos 需人工验证 |
| 多帧对象 | 当前每帧一个文件，未实现多帧 Secondary Capture |
| 彩色图像 | 支持 JPEG 彩色（`YBR_FULL_422`），但真实样本少 |
| JPEG 2000 / PNG | 未实现封装，会降级为原始图片并给警告 |
| 传输语法协商 | 只写 JPEG Baseline（`1.2.840.10008.1.2.4.50`） |

前两项作为后续 issue 跟踪。
