// Marketing Research Radar 的论文主流程在 packages/backend/src/radar/ 中单次评分，入选门槛由后台保存
// （默认 60）；这里只保留“全部论文”的浏览下限。

export const SELECTION = {
  /**
   * 浏览“全部论文”（网页列表、接口和 RSS 的全部模式）只出分数不低于这个数的资料，没评上分的照常出；
   * 搜索仍覆盖全部。
   */
  browseFloor: 40,
} as const;
