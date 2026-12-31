/**
 * F3 服务模式**人工金标**（语言学标注，非实现输出回填）。
 *
 * 来源：english-reading-visual-test.md 的 7 个语法压力小节，与用户截图一致。
 * 标注口径：逐句按语言学判断「应当成为意群起首」的边界，取该起首词在块内纯文本
 * 的字符 offset。收录三类边界：
 *   - 从句引导词（who / that / which / when / because / until / although ...）
 *   - 主句主干谓语（published / announced / were ...），层级应回落 0
 *   - 主要介词短语 / 分词短语起点（in / on / of / covering / working ...）
 * 刻意**不收录**纯版式凑行位置、模型误判的伪从句（如第一句 `metabolism`/`these`、
 * 第四句 `ordered`/`had`），也不按算法口径推演——这是与 temp/manual-expect.mjs
 * 「按同一套算法在纸上推演」的本质区别。
 *
 * level 只对语言学层级明确的边界标注（第一节嵌套链 + 主干），其余留空不强制。
 * 每项：[offset, expectLevel|null, 说明]。
 */
export const GOLD_BLOCKS = [
  {
    id: 'B1',
    section: '一、嵌套定语从句链（预期出现 level 3）',
    bounds: [
      [14, 1, 'who led the team：第一层关系从句'],
      [31, 2, 'that discovered the enzyme：第二层关系从句'],
      [58, 3, 'which regulates metabolism：第三层关系从句（截图预期 level 3）'],
      [85, 0, 'published her findings.：主句主干，层级回落 0'],
      [121, 1, 'which owns the factory：第一层关系从句'],
      [144, 2, 'that produces the chips：第二层关系从句'],
      [168, 3, 'that power these devices：第三层关系从句'],
      [193, 0, 'announced layoffs.：主句主干，层级回落 0'],
      [228, 1, 'who had been studying：关系从句'],
      [327, 1, 'that the warming water temperatures：concluded 的宾语从句'],
      [398, 2, 'which the local fishermen had reported：非限制性定语从句'],
      [476, 0, 'were the most likely cause：主句主干，层级回落 0'],
    ],
  },
  {
    id: 'B2',
    section: '二、多重介词短语',
    bounds: [
      [18, null, 'in the small conference room'],
      [47, null, 'on the second floor'],
      [67, null, 'of the building near the river'],
      [117, null, 'above the fireplace'],
      [137, null, 'in the corner of the library'],
      [166, null, 'at the end of the hall'],
      [229, null, 'of the annual report'],
      [250, 1, 'covering sales：分词短语（acl）'],
      [265, null, 'during the last quarterly meeting'],
      [299, null, 'with notes'],
      [347, null, 'during the early spring season months'],
      [385, null, 'before the first heavy summer storms'],
      [422, null, 'with rain'],
    ],
  },
  {
    id: 'B3',
    section: '三、状语从句叠加定语从句',
    bounds: [
      [17, null, 'who hired me：关系从句'],
      [54, null, 'that he had built：关系从句'],
      [111, null, 'that hit the coast：关系从句'],
      [157, null, 'who stayed behind：关系从句'],
      [193, null, 'Although the committee：让步状语从句'],
      [250, null, 'that the junior engineers submitted：关系从句'],
      [378, null, 'until the board：时间状语从句'],
      [450, null, 'that the external consultants prepared：关系从句'],
    ],
  },
  {
    id: 'B4',
    section: '四、主语从句与表语从句',
    bounds: [
      [33, null, 'when the shipment：表语从句内的疑问从句'],
      [80, null, 'That she refused the offer：主语从句（句首）'],
      [203, null, 'that the annual fundraising campaign：宾语从句'],
      [241, null, 'which the alumni association had organized：非限制性定语从句'],
      [284, null, 'with considerable success'],
      [310, null, 'over the past five years'],
      [336, null, 'would be expanded：主句谓语'],
      [354, null, 'to include several regional chapters'],
      [420, null, 'without any formal support'],
      [447, null, 'from the central office'],
    ],
  },
  {
    id: 'B5',
    section: '五、并列结构混合从属结构',
    bounds: [
      [30, null, 'and the board approved it：并列'],
      [57, null, 'but the budget was cut later：转折并列'],
      [141, null, 'until the director arrives：时间状语从句'],
      [260, null, 'that demonstrates their ability：关系从句'],
      [292, null, 'to analyse primary sources：不定式并列'],
      [320, null, 'to evaluate competing interpretations：不定式并列'],
      [358, null, 'and to present their conclusions：不定式并列'],
      [400, null, 'and they must defend the project：并列主句'],
      [433, null, 'before a committee'],
      [452, null, 'of three faculty members'],
    ],
  },
  {
    id: 'B6',
    section: '六、非限定动词后置定语',
    bounds: [
      [11, null, 'built in 1890：过去分词后置定语'],
      [91, null, 'approved by the council：过去分词后置定语'],
      [241, null, 'working alone at night：现在分词后置定语'],
      [318, null, 'covered with oil：过去分词后置定语'],
    ],
  },
  {
    id: 'B7',
    section: '七、三十词以上真实长句',
    bounds: [
      [67, null, 'that had been installed：关系从句'],
      [154, null, 'that the insulation had cracked：宾语从句'],
      [204, null, 'because the original supplier：原因状语从句'],
      [262, null, 'than the specification required：比较从句'],
    ],
  },
];

/** 金标语料正文（与 english-reading-visual-test.md 一致的 7 个压力块）。 */
export const GOLD_TEXT = [
  'The scientist who led the team that discovered the enzyme which regulates metabolism published her findings. The company which owns the factory that produces the chips that power these devices announced layoffs. The researchers who had been studying the migration patterns of the coastal birds for more than a decade concluded that the warming water temperatures near the northern feeding grounds, which the local fishermen had reported long before the official survey began, were the most likely cause of the decline.',
  'The committee met in the small conference room on the second floor of the building near the river. The painting hung above the fireplace in the corner of the library at the end of the hall. The senior analyst checked all figures of the annual report covering sales during the last quarterly meeting with notes. The large garden needs careful work during the early spring season months before the first heavy summer storms with rain.',
  'When the manager who hired me retired, the department that he had built slowly lost its focus. After the storm that hit the coast had passed, the volunteers who stayed behind cleared the road. Although the committee had already reviewed the proposal that the junior engineers submitted during the previous quarter, the final decision about the new production line was postponed until the board could examine the revised budget and the safety reports that the external consultants prepared.',
  'The problem is that nobody knows when the shipment that we ordered will arrive. That she refused the offer from the company in Boston is understandable to her colleagues. The board of trustees announced that the annual fundraising campaign, which the alumni association had organized with considerable success over the past five years, would be expanded to include several regional chapters that had previously operated without any formal support from the central office.',
  'The manager reviewed the plan and the board approved it, but the budget was cut later. You can start the meeting without me, or you can wait until the director arrives with the files. Students who wish to graduate with honours must complete a research project that demonstrates their ability to analyse primary sources, to evaluate competing interpretations and to present their conclusions clearly, and they must defend the project before a committee of three faculty members.',
  'The bridge built in 1890 and repaired twice since then still carries heavy traffic. A plan approved by the council but criticized by residents will be reviewed again in May. The manuscript discovered in the archive had been copied by a monk working alone at night. The tools used for the repair were left on the bench covered with oil.',
  'When the maintenance team finally inspected the underground cables that had been installed during the construction of the eastern tunnel, they discovered that the insulation had cracked in several places because the original supplier had used a cheaper material than the specification required.',
];

/** 行尾裸功能词（回归保护，与 vstf.ts NO_LINE_END_WORDS 同口径的核心集）。 */
export const BARE_TAIL = new Set([
  'the', 'a', 'an', 'this', 'these', 'those', 'my', 'your', 'his', 'her', 'its', 'our', 'their',
  'and', 'but', 'or', 'nor', 'yet', 'so', 'of', 'in', 'on', 'at', 'by', 'with', 'from', 'to',
  'into', 'about', 'over', 'under', 'between', 'through', 'for',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'do', 'does', 'did', 'have', 'has', 'had',
  'will', 'would', 'can', 'could', 'may', 'might', 'shall', 'should', 'must',
]);
