# r78 设计稿：流程图按时间波次分组，角色可重复出现

> 状态：设计稿（v1，2026-12-17）。本任务只交付设计规格，**不修改任何产品源码与测试**；实现方按本稿落 `src/client/viewmodel.ts` 的 `flowLayoutOf` 与 `src/client/views/FlowCanvas.tsx` 的 4 处图例/无障碍文案。
>
> 范围：需求任务卡 y1（`docs/teamflow/2026-12-17-r78-flow-role-recurrence/`）。目标一句话：**流程图不再让同一角色全计划只出现一次；改为先按时间划「波次」，同一波次内同一角色归一个角色块（多张任务卡），同一角色跨波次各自重复成一个块（`stage.key` 形如 `wave:role`，全局唯一）。**

---

## 1. 目标、问题与设计决策

### 1.1 现状（r75，已实现）

`src/client/viewmodel.ts:3138-3196` 的 `flowLayoutOf(flow, width)` step2 以

```ts
const key = node.roleId ?? node.roleName ?? FLOW_ROLE_FALLBACK
```

把**全计划所有同 key 的任务合成一个阶段**，阶段顺序 = 角色在计划中首次出现的顺序。后果：

- 后端工程师在任务 1、2 和任务 4、5 各干一段，画布上只出现一个「后端工程师 ×4」块，看不出中间发生过「测试」阶段、也看不出先后；
- 「阶段」只表达角色承载量，不表达推进顺序；r75 连接线也只能在角色块之间连，无法表达真实时间先后。

### 1.2 r78 结论

1. **划分时间是第一层**：用已有 `flowStartOf` / `flowEndOf`（`viewmodel.ts:3090-3137`）取的起止时间，把任务按半开区间 `[startAt, endAt)` 的重叠关系划成**时间波次**（wave，波次内并发/重叠，波次间按时间先后）。无时间任务单独归入末尾「时间待定」波次。
2. **波次内角色归块是第二层**：同一波次内，按 `roleId ?? roleName ?? FLOW_ROLE_FALLBACK` 归角色块（stage）；同角色多任务 = 同一块多张卡；角色块顺序 = 该角色在本波次内首次出现的计划顺序。
3. **同角色跨波次不合并**：每个波次各自成块，块名可以重复出现；阶段身份从「角色」改为「波次 + 角色」，`stage.key = `${waveIndex}:${roleKey}``（如 `0:dev`、`1:qa`、`2:dev`）。
4. **其余全部沿用 r75**：阶段头结构（序号徽标 + 图标 + 阶段名 + ×N）、卡片内容（角色前缀/标题/时长/状态胶囊/`↑N`/`↗`）、块内卡片排序、网格与高度、宽高断点、颜色与层级、键盘可达与挂载面契约，均不改。
5. **`FlowCanvas.tsx` 尽量不动**：组件只做 `flowLayoutOf` 的渲染与量宽。唯一必须改的是 4 处面向用户的图例/`aria-label` 文案「上一阶段」→「上一波次」（理由见 §5.3）；不改 DOM 结构、不改 props、不改事件、不改 CSS。

### 1.3 区域职责（一个区域只回答一个问题）

| 区域 | 只回答的问题 | 不在这里回答 |
|---|---|---|
| 画布 `[data-region="task-flow"]` 整体 | 这个计划按**时间先后**怎么推进、每个时段有哪些角色在并行做什么 | 任务详情、成员是谁、写域/返工/暂停（在任务页/成员页） |
| 一个波次（视觉上是一组连续的阶段块） | 这一「时间窗」内有哪些角色块、各几张卡 | 不新增独立波次标题/时间轴（本版不改 FlowCanvas 结构；波次由「位次 + 连接线」隐式表达） |
| 一个阶段块（角色块） | 同一波次里这个角色有哪些任务、共几张、是否都已做完 | 不表达跨波次累计（同角色跨波次是另一块、另一个序号） |
| 阶段头（序号 + 图标 + 名字 + ×N） | 这是第几个阶段块、什么角色、几张卡 | 不重复显示卡片标题；不是按钮 |
| 一张任务卡 | 某一个任务 | 不重复显示所属阶段名（只有角色前缀）；依赖细节在 `↑N` 徽标与 title/aria |
| 阶段间连接线 + 图例 | 上一波次是否全部完成（实线/虚线） | 不画任务级依赖、不画同波次块间关系、不显示「跨阶段」 |

同一条信息不两处重复：角色名只在阶段头出现一次（卡片上 r71 保留的角色前缀是卡片**自身**的角色归属，属于卡片元信息，不是阶段头复述，r71 不回归）；`×N` 只在 N>1 时出现；连接线不附文字计数，图例只在有连接线时出现一次。

---

## 2. 输入与时间语义（精确）

### 2.1 现有取值函数（不改）

- `flowStartOf(node)`：`node.duration?.startAt` 是有限 `number` 才返回该值；`0` 是合法时间；不看 `state`。**`undefined` / `null` / 非有限数 → `null`（无时间）。**
- `flowEndOf(node, start)`：优先 `endAt`（仅当 `Number.isFinite` 且 `endAt >= start`）；否则 `start + (Number.isFinite(ms) ? ms : 0)`；最后 `Math.max(end, start)`。**不读系统时钟**，只有 `startAt` 而无 `endAt`/`ms` → `endAt = startAt`（零时长点区间）。
- `flowRoleKeyOf(node) = node.roleId ?? node.roleName ?? FLOW_ROLE_FALLBACK`（`FLOW_ROLE_FALLBACK = '角色未记录'`；只用 `??`，空字符串也是有效 key，与 r75 一致、不额外 trim；阶段**显示名**仍由 `flowRoleNameOf(first)` 产出：`roleName.trim() || roleId.trim() || FLOW_ROLE_FALLBACK`）。
- `flowStageIconOf(roleId, roleNameKey)`：先用 `roleId`（大小写/空白归一后）查六类图标表，查不到再看第二参；两参都未命中 → `generic`。

### 2.2 波次定义

- 把定时任务视为半开区间 `[startAt, endAt)`。**同一波次 = 这些区间在时间轴上重叠的连通分量**（相互重叠或经链式重叠连通）。
- 前后紧邻但不相交（`B.startAt >= A.endAt`，正时长）属于**先后脚 → 不同波次**：B 归下一波次。
- 特例：**零时长任务**（`startAt === endAt`）落在某个正时长波次**内部**（`wave.start < t < wave.end`）时并入该波次；落在该波次**上边界** `t === wave.end` 时按「先后脚」归下一波次。
- 特例：**同刻零时长任务簇**形成「即时波次」`[t, t]`。第一条在 `t` 的零时长任务开新波次，后续同刻零时长任务（以及同刻开始的正时长任务）并入它。
- **全部无时间任务**（`flowStartOf === null`，含无 `startAt` 的待开始任务）无法落入任何时间区间：合并为**末尾一个波次**（「时间待定」；不新增可见标题）。若存在定时波次，则排在所有定时波次之后；若全部任务都无时间，它就是唯一波次，行为退化为 r75 的「按角色首次出现分组」（不重复角色）。

### 2.3 决策与理由（实现与评审以本节为准）

| 决策 | 理由 |
|---|---|
| 相邻波次以重叠（半开区间相交）而非「时间相近」判定 | 不发明任何时间阈值；与 r71「同泳道按开始时间有序不重叠」的时间语义同源，可纯函数复现 |
| 先后脚 `B.start === A.end` 归新波次（仅零时长同刻例外） | 半开区间 `[A.start,A.end)` 不带 `A.end`，B 是 A 之后开始的工作；否则「串行下一步」会被画成同波并发 |
| 零时长任务内部并入、即时波次特例 | r75 测试夹具与真实数据里存在「只有 `startAt`」的任务；同一时刻开始的零时长任务应视为同波并发，`flowStartOf` 返回 `0` 等合法值不得当无时间 |
| 同波次内角色块按 `planIndex` 首次出现排序 | 不按角色名字/字典序/任务数重排；与 r75 阶段序同规则，保持用户对计划顺序的心理模型；块内卡序仍按时间（r75 规则） |
| 同角色跨波次**不合并**（即使相邻两波且中间无其他角色） | 「重复出现」是本次需求；相邻波次同名块由连接线（实/虚线）分隔，若合并会让「上一波次是否全部完成」的线语义失真 |
| 全局 `displayIndex` 顺延、`count` 只算本块 | 序号回答「第几个阶段块」；`×N` 回答「这块几张卡」，不做跨波累计 |
| 不新增波次头/时间轴/波次徽标 | 需求要求 FlowCanvas 尽量不动；波次靠分组位置 + 跨波连线的有无被读出，且不引入新文案与新视觉噪音 |
| 连接线只跨波次，且取「上一波次最后一块 → 下一波次第一块」 | 一块之内和同波多角色块之间是并列/同时关系；跨波才存在「是否推进到下一步」。详见 §5 |

---

## 3. 波次划分算法（可直接照写）

### 3.1 步骤

```ts
// 输入：flow.nodes（计划顺序）、flow.edges；输出前先算好 W/C/cols/cardW（§6.2，沿用 r75）。
if (flow.nodes.length === 0) return { width: W, height: 0, nodes: [], stages: [], stageLinks: [] };

type Entry = { node: FlowNodeView; planIndex: number; startAt: number | null; endAt: number };
const timed: Entry[] = [];
const untimed: Entry[] = [];
flow.nodes.forEach((node, planIndex) => {
  const startAt = flowStartOf(node);
  if (startAt === null) untimed.push({ node, planIndex, startAt: null, endAt: 0 });
  else timed.push({ node, planIndex, startAt, endAt: flowEndOf(node, startAt) });
});

// 1) 定时任务按 (startAt, endAt, planIndex) 升序；零时长排在同刻正时长之前
timed.sort((a, b) =>
  a.startAt! - b.startAt! || a.endAt - b.endAt || a.planIndex - b.planIndex);

// 2) 单遍扫描合并为连通波次
type Wave = { entries: Entry[]; start: number; end: number; untimed: boolean };
const waves: Wave[] = [];
for (const e of timed) {
  const cur = waves[waves.length - 1];
  const joins =
    cur !== undefined &&
    !cur.untimed &&
    (e.startAt! < cur.end || (e.startAt! === cur.end && cur.start === cur.end));
  if (!joins) waves.push({ entries: [e], start: e.startAt!, end: e.endAt, untimed: false });
  else {
    cur.entries.push(e);
    cur.end = Math.max(cur.end, e.endAt); // 链式重叠继续吞并后续任务
  }
}
if (untimed.length > 0) {
  waves.push({ entries: untimed, start: 0, end: 0, untimed: true }); // 末尾「时间待定」波次
}
```

`cur.untimed` 只在此处防御（untimed 只追加一次且在最后），不参与比较。定时波次的 `start/end` 仅用于扫描比较，**不进入任何 UI 或几何**。

```ts
// 3) 波次内 → 角色块（stage）
const stages: FlowStageView[] = [];
const waveStageIndices: number[][] = waves.map(() => []);
let stageIndex = 0;
let cursorY = FLOW_PADDING; // 12
for (let waveIndex = 0; waveIndex < waves.length; waveIndex++) {
  const wave = waves[waveIndex]!;
  // 角色块顺序：本波次内按 planIndex 升序首次出现（Map 保留插入序）
  const byRole = new Map<string, Entry[]>();
  for (const e of wave.entries.slice().sort((a, b) => a.planIndex - b.planIndex)) {
    const roleKey = flowRoleKeyOf(e.node);
    const list = byRole.get(roleKey);
    if (list) list.push(e);
    else byRole.set(roleKey, [e]);
  }
  for (const [roleKey, entries] of byRole) {
    entries.sort(compareCards); // r75 块内排序，见 §3.4
    const n = entries.length;
    const rows = Math.max(1, Math.ceil(n / cols));
    const height =
      FLOW_STAGE_HEAD_HEIGHT + FLOW_STAGE_HEAD_GAP +
      rows * FLOW_CARD_HEIGHT + (rows - 1) * FLOW_CARD_GAP;
    const y = round2(cursorY);
    const first = entries[0]!.node;
    const roleId = first.roleId;
    const stage: FlowStageView = {
      key: `${waveIndex}:${roleKey}`,
      index: stageIndex,
      displayIndex: String(stageIndex + 1).padStart(2, '0'),
      ...(roleId === undefined ? {} : { roleId }),
      name: flowRoleNameOf(first),
      icon: flowStageIconOf(roleId, roleKey),
      count: n,
      allDone: entries.every((e) => e.node.status === 'done'),
      x: FLOW_PADDING, y, width: C, height,
      headWidth: C, headHeight: FLOW_STAGE_HEAD_HEIGHT,
      cols, rows, nodes: [],
    };
    entries.forEach(({ node }, k) => {
      const row = Math.floor(k / cols);
      const col = k % cols;
      const cell = flowNodeViewOf(node);
      const up = upstreamOf.get(node.id); // 沿用 r75：Map<string, { ids: string[]; pending: number }>
      stage.nodes.push({
        ...cell,
        x: round2(FLOW_PADDING + col * (cardW + FLOW_CARD_GAP)),
        y: round2(y + FLOW_STAGE_HEAD_HEIGHT + FLOW_STAGE_HEAD_GAP + row * (FLOW_CARD_HEIGHT + FLOW_CARD_GAP)),
        width: cardW, height: FLOW_CARD_HEIGHT,
        stageKey: stage.key, stageIndex,
        upstream: up?.ids ?? [],
        upstreamPending: up?.pending ?? 0,
      });
    });
    stages.push(stage);
    waveStageIndices[waveIndex]!.push(stageIndex);
    stageIndex += 1;
    cursorY = cursorY + height + FLOW_STAGE_GAP; // 阶段块之间的 28px 间距不变
  }
}

// 4) 连接线：只在相邻波次之间各一条
const links: FlowStageLinkView[] = [];
for (let w = 0; w + 1 < waves.length; w++) {
  const from = stages[waveStageIndices[w]![waveStageIndices[w]!.length - 1]!]!;
  const to = stages[waveStageIndices[w + 1]![0]!]!;
  links.push({
    key: `${from.key}->${to.key}`,
    fromIndex: from.index,
    toIndex: to.index,
    d: `M ${round2(W / 2)} ${round2(from.y + from.height + FLOW_CONNECTOR_INSET)} L ${round2(W / 2)} ${round2(to.y - FLOW_CONNECTOR_INSET)}`,
    upstreamDone: waves[w]!.entries.every((e) => e.node.status === 'done'),
  });
}

// 5) 展平与总高：沿用 r75
const nodes = stages.flatMap((s) => s.nodes);
const last = stages[stages.length - 1]!;
const height = last.y + last.height + FLOW_PADDING;
return { width: W, height, nodes, stages, stageLinks: links };
```

### 3.2 关键不变量

1. 每个 `flow.nodes[i]` 恰好进入一个波次、一个角色块、一张卡；`layout.nodes.length === flow.nodes.length`且顺序=阶段顺序→块内顺序；`stages.flatMap(s=>s.nodes)` 与 `layout.nodes` 一致。
2. `stage.key` 唯一：`waveIndex` 是非负整数、`roleKey` 在波次内由 `Map` 唯一；拼接 `waveIndex + ':' + roleKey` 不会跨波碰撞（任意 `roleKey` 是否含 `:` 都不影响：不同 `waveIndex` 的十进制前缀不同，首个冒号前的内容就不同）；同波不同 roleKey 在 `Map` 中不同。
3. 每个波次至少产出一个阶段块；阶段按「波次升序 → 波次内角色块序」展平；所以 `stage.index` 单调递增，`displayIndex = String(index+1).padStart(2,'0')`（≥100 自然三位）。
4. `stageLinks.length === max(0, waves.length - 1)`；每个链接的 `toIndex === fromIndex + 1`、`fromIndex === waveStageIndices[w]` 最后一项、`toIndex === waveStageIndices[w+1]` 第一项；两阶段之间 `to.y - (from.y + from.height) === FLOW_STAGE_GAP`（28），故 `d` 的竖向跨度恒为 20。
5. 无时间波次也不会被连出线（它是最后一个波次，`w + 1 < waves.length` 不成立）。
6. 纯函数、确定性、不读时钟/随机数、不修改入参 `flow` 与节点对象；同一输入两次 `deepEqual`。

### 3.3 边界与例子（每条都能直接写成单测）

| # | 输入（任务 `role [startAt, endAt)`，未标者为零时长/无时间按注） | 波次 / 阶段键与结果 |
|---|---|---|
| B1 并行重叠 | `d1 dev[0,10)`、`d2 dev[5,15)` | 波0：`0:dev` ×2；无连接线 |
| B2 链式重叠 | `a dev[0,10)`、`b dev[5,8)`、`c dev[9,20)` | 单波（c.start 9 < 当前 end 10）：`0:dev` ×3 |
| B3 先后脚 | `a dev[0,10)`、`b dev[10,20)` | 两波：`0:dev`、`1:dev`（不合并）；1 条线 `0:dev->1:dev` |
| B4 同刻零时长簇 | `a dev[5,5)`、`b dev[5,5)` | 单波：`0:dev` ×2（即时波次） |
| B5 同刻零时长 + 正时长 | `a dev[5,5)`、`b dev[5,15)` | 单波：`0:dev` ×2（排序零时长在前；正时长把波次 end 延到 15） |
| B6 零时长落在正时长内部 | `a dev[0,10)`、`b dev[5,5)` | 单波：`0:dev` ×2 |
| B7 零时长落在正时长上边界 | `a dev[0,10)`、`b dev[10,10)` | 两波：`0:dev`[a]、`1:dev`[b] |
| B8 全部无时间 | `u1 dev`、`u2 qa`、`u3 dev` | 唯一波（index 0）：`0:dev`[u1,u3]、`0:qa`[u2]；无连接线、无图例 |
| B9 部分无时间 | `a dev[0,10)`、`b qa[20,30)`、`u1 dev`、`u2 qa` | 波0 `0:dev`[a]；波1 `1:qa`[b]；波2（无时间）`2:dev`[u1]、`2:qa`[u2]（块序按计划首次）；线 2 条：`0:dev->1:qa`、`1:qa->2:dev` |
| B10 待开始（pending）带 `startAt` | `p dev[100,110)` status pending；`d dev[0,10)` status done | 按时间：波0 `0:dev`[d]，波1 `1:dev`[p]；状态不影响波次归属；线 `0:dev->1:dev`，`upstreamDone=true` |
| B11 待开始无 `startAt` | 同 B8 的 `u*` | 归末尾无时间波（与状态无关；draft/pending 无时间一视同仁） |
| B12 同刻不同时长 | `a dev[0,10)`、`b qa[0,100)`、`c dev[0,20)` | 单波两角色块：`0:dev`[a,c]（a 先）、`0:qa`[b]；块序看计划首次出现而非时长；无连接线 |
| B13 负 `ms` / `endAt<startAt` | `startAt=100, endAt=50` 或 `ms=-5` | `flowEndOf` 钳制到 `startAt` → 零时长 `[100,100)`；按 B4–B7 处理 |
| B14 `startAt=0` | `a dev[0,10)`、`b dev[5,5)` | 0 合法，不当作无时间：单波 `0:dev` ×2 |
| B15 `startAt` 非法/缺失 | `NaN`/`Infinity`/字符串/`undefined`/`null` | `flowStartOf === null` → 无时间波（B8/B9/B11） |
| B16 开始时间有、`ms` 为负且无 `endAt` | `a dev startAt=10, ms=-100` | `[10,10)` 零时长；若单独则即时波 `0:dev` |
| B17 同角色相邻波次 | 同 B3 | 两块、两个序号 `01`/`02`、各自 `count`；中间 1 条线（颜色取波0 是否全 done） |
| B18 结束即新波次但中间有空档 | `a[0,10)`、`b[100,110)` | 波0/波1；位置仍相邻 28px（空档不拉伸，r71 结论保持），连线 1 条 |
| B19 单任务 | `only dev[0,10)` 或唯一无时间 `only dev` | 1 波 1 块：`0:dev`、`displayIndex='01'`、`count=1`（不渲染 ×1）、`H=100`、无连接线、无图例 |
| B20 空计划 | `nodes: []` | 提前返回 `{ width: W, height: 0, nodes: [], stages: [], stageLinks: [] }`（不产生波次） |
| B21 大量波次 | 100 个互不相邻的单任务波次 | 100 个阶段，`displayIndex` 依次 `01`…`100`，最后 `100`；高度按公式累加（无上层封顶） |
| B22 角色 key 退化 | 无 `roleId` 无 `roleName` | `roleKey = '角色未记录'`、块名 `角色未记录`、key `w:角色未记录`、图标按 roleName key `'角色未记录'` 未命中 → `generic` |
| B23 同名不同 `roleId` | `r1 roleId=a roleName=同名`、`r2 roleId=b roleName=同名`，同波 | 两个块：`0:a`、`0:b`，显示名都叫「同名」但 `roleId`/key/图标各自独立，不合并 |
| B24 同 `roleId` 不同 `roleName` | `x roleId=dev roleName=开发`、`y roleId=dev roleName=前端`，同波 | 合并为一个块 `0:dev`（key 用 `roleId`）；块名取块内排序后首卡的 `flowRoleNameOf`（r75 既有规则，见 §3.4）；两张卡都显示 |

### 3.4 块内排序（沿用 r75，不改）

```ts
function compareCards(a: Entry, b: Entry): number {
  const aHas = a.startAt !== null, bHas = b.startAt !== null;
  if (aHas !== bHas) return aHas ? -1 : 1;             // 有时间的在前
  if (aHas) {
    if (a.startAt !== b.startAt) return a.startAt - b.startAt!;
    if (a.endAt !== b.endAt) return a.endAt - b.endAt; // 含 endAt / start+ms 解析后的结果
  }
  return a.planIndex - b.planIndex;                    // 最后按计划顺序稳定落位
}
```

- 同一波次内要么全部定时（`aHas` 均 true），要么全部无时间（均 false）；比较器保留通用形态，不依赖这一前提。
- 块的 `name` 取自**排序完成后**第一张卡（与 r75「first = sortedEntries[0]」一致）；`roleId`、`icon` 也据它取（B24 下不因谁先开始而改变合并关系，只影响显示名/roleId 展示值，与 r75 行为等价）。
- 块内卡序与波次归属互相独立：先定波次 → 定块 → 块内按时间。

---

## 4. 阶段身份、顺序与唯一性

| 项 | 规则 | 例子（计划顺序：d1 dev、d2 dev、q1 qa、d3 dev、d4 dev；时间 `[0,10)`、`[5,15)`、`[20,30)`、`[40,50)`、`[35,45)`） |
|---|---|---|
| 波次序号 `waveIndex` | 0 起，按扫描结果先后（无时间波最后，也占一个序号） | 波0 `[0,15)`、波1 `[20,30)`、波2 `[35,50)` |
| 角色 key `roleKey` | `roleId ?? roleName ?? FLOW_ROLE_FALLBACK` | `dev`、`qa`、`dev` |
| `stage.key` | `` `${waveIndex}:${roleKey}` `` | `0:dev`、`1:qa`、`2:dev` |
| `stage.index` | 全局数组下标，0 起，跨波连续 | 0、1、2 |
| `stage.displayIndex` | `String(index+1).padStart(2,'0')` | `01`、`02`、`03` |
| `stage.name` | 块内排序后首卡的 `flowRoleNameOf` | 后端工程师、测试、后端工程师 |
| `stage.count` | 本波本角色卡数（跨波不累计） | 2、1、2 |
| `stage.allDone` | 本块全部卡 `status === 'done'` | true、false、… |

**顺序不变量**：阶段块顺序 =（波次扫描结果顺序，波次内按 `roleKey` 首次出现的 `planIndex` 升序）。不以 `startAt` 重排块（B12）、不按名称/数量排序、不被依赖边影响（依赖只影响卡片 `upstream`/`upstreamPending`）。

> `stage.roleId` 仍只在首卡有 `roleId` 时输出（`undefined` 时省略字段，r75 契约不变）；`FlowStageView` / `FlowStageLinkView` / `FlowLayout` 三个类型的字段**无需新增、无需改名**。

---

## 5. 连接线与图例语义

### 5.1 几何

- 只在**相邻波次**之间画一条线：源 = 上一波次的**最后一个阶段块**（`fromIndex = waveStageIndices[w].at(-1)`），目标 = 下一波次的**第一个阶段块**（`toIndex = waveStageIndices[w+1][0]`）。
- 这两个阶段在展平数组里恒相邻（`toIndex === fromIndex + 1`），间距仍是 `FLOW_STAGE_GAP = 28`。所以路径公式、`cx = round2(W/2)`、两端各内缩 `FLOW_CONNECTOR_INSET = 4`、竖向跨度 `28 - 8 = 20` **全部沿用 r75**；`data-flow-stage-link` 与 React key 用新的 `link.key = `${from.key}->${to.key}``（如 `0:dev->1:qa`）。
- **同波次内的多个角色块之间不画线**；同波次只有一块时自然也没有额外线。

### 5.2 颜色/线型（沿用 r75，不改）

- `link.upstreamDone === true`（**上一波次所有块、所有卡都 `done`**）→ 实线、`state-success-primary`、箭头 `done` 色；
- 否则 → 虚线 `6 4`、`label-secondary`、箭头 `undone` 色；
- 线宽 2、箭头 8×8、`z-index`：卡片 3 > 线 2 > 阶段头 1；线不拦截指针。
- 判定来源是**整波次**（`waves[w].entries.every(done)`），不是仅 `from` 这一块的 `allDone`。反例：波0 有 dev(未完成) 与 qa(完成) 两块，则 `0:qa -> 1:dev` 仍为虚线——上一波次整体还没完成。

### 5.3 FlowCanvas 唯一改动：4 处文案

波次语义要求把图例/无障碍名里的「上一阶段」改成「上一波次」；不改则屏幕阅读器与图例会把「上一波次是否全部完成」误报成「仅上一阶段块」。逐字替换：

| # | 位置 | r75 原文 | r78 文案 |
|---|---|---|---|
| 1 | `canvasLabel` 后缀（仅 `stageLinks.length > 0` 时追加） | `；实线箭头表示上一阶段全部完成，虚线表示未全部完成` | `；实线箭头表示上一波次全部完成，虚线表示未全部完成` |
| 2 | 图例 `[data-flow-legend]` 的 `title` | `实线 = 上一阶段全部完成；虚线 = 上一阶段未全部完成` | `实线 = 上一波次全部完成；虚线 = 上一波次未全部完成` |
| 3 | 图例第一段 `<span>` | `实线 = 上一阶段全部完成` | `实线 = 上一波次全部完成` |
| 4 | 图例第二段 `<span>` | `虚线 = 上一阶段未全部完成` | `虚线 = 上一波次未全部完成` |

除此之外 `FlowCanvas.tsx` **零改动**：不新增 props/分支/元素/CSS；`stage.key` 与 `link.key` 已通过现有 `data-flow-stage={stage.key}`、`data-flow-stage-link={link.key}` 自动生效；`stageLinks.length > 0` 的门控天然实现「单波次无图例」。挂载面（`HistoryTab`、`TasksTab`、`LibraryPage` 三处）继续只传 `flow` 与 `onSelectTask`，契约不变。

---

## 6. 沿用 r75 的视觉规格（实现直接取值）

### 6.1 设计 token（不新增）

| 语义 | Token | 使用处 |
|---|---|---|
| 正文主色 | `label-primary` | 阶段名（600）、卡片标题、序号徽标文字 |
| 正文次色 | `label-secondary` | 时长、状态胶囊文字（中性）、图例文字、数量徽标、未完成（虚线）连接线/箭头 |
| 三级/装饰文字 | `label-tertiary` | `↑N` 为 0 时的中性依赖徽标、卡片中性态左竖条、`↗` 图标 |
| 容器/描边 | `bg-layer-1`、`bg-layer-2`、`bg-base`、`border-l1`、`border-l2`、`border-l3` | 卡片底 `bg-layer-1`；阶段头/序号徽标/数量徽标底 `bg-layer-2`/`bg-layer-1`；边框 `border-l1` 等（与 r75 一致） |
| 交互底 | `interactive-bg-hover`、`interactive-bg-active` | 卡片 hover / pressed 底（沿用 r75） |
| 正常/完成（success） | `state-success-primary` | 完成态左竖条、已完成/已全部完成实线、done 箭头 |
| 进行中（business） | `state-business-primary` | running/进行中左竖条与状态胶囊 |
| 警示（warn） | `state-warn-primary` | `upstreamPending > 0` 的 `↑N`、警示态左竖条/胶囊 |
| 错误（danger） | `state-error-primary` | failed 左竖条/胶囊 |
| 焦点轮廓 | 沿用 r75 既有 focus-visible 2px 轮廓 token | 卡片 `:focus-visible` |

**对比度自查（按 WCAG AA）**：本稿**不新增任何前景/背景配色组合**，只把图例/aria 文案中的「阶段」改为「波次」（字号、字重、颜色不变），并新增 `wave:role` 形式的 key（不进入 UI 文本）。正文组合（≥4.5:1）：`label-primary` / `label-secondary` / `warn-primary` / `state-*-primary` 胶囊文字在 `bg-layer-1` 或 `bg-layer-2` 上，以及图例文字、徽标文字；非文本图形（图标、连接线、箭头、竖条 ≥3:1）沿用 r75。r75 设计稿记录这些组合当时**未做真机 `getComputedStyle` 实测**（仅要求落地时实测并按既有退路修正），本稿不虚报「已通过」；r78 实现无需新增测量组合，但若实现方在宿主实测发现不达标，按 r75 §2.4 的既有退路处理，不得发明新颜色。

### 6.2 尺寸 / 间距 / 字号取值表

| 项 | 取值（px 除注明） | 说明 |
|---|---|---|
| `FLOW_PADDING` | 12 | 画布四边留白；首阶段 `y=12`，总高末尾 +12 |
| `FLOW_MIN_WIDTH` / `FLOW_CARD_MIN_WIDTH` | 240 / 240 | 画布最小宽、单卡最小宽 |
| 归一化宽 `W` | `flowLayoutWidthOf(width)`：非有限 → 240；否则 `max(240, floor(width))` | 传入宽恒 ≥240；小于 240 的外层容器横向滚动（r75 既有） |
| 内容宽 `C` | `W - 24` | 阶段头/卡片栅格可用宽 |
| 列数 `cols` | `max(1, floor((C + 6) / 246))` | `246 = 240 + 6`；`C<486` 单列 |
| 卡片宽 `cardW` | `round2((C - (cols - 1) * 6) / cols)` | 双列时 `C=486 → 240`；单列时 `= C` |
| `FLOW_CARD_GAP` | 6 | 卡片水平/垂直间隙 |
| `FLOW_CARD_HEIGHT` | 56 | 单卡高（含两行文本） |
| `FLOW_STAGE_HEAD_HEIGHT` | 36 | 阶段头高（也是阶段头只读矩形高） |
| `FLOW_STAGE_HEAD_GAP` | 8 | 阶段头与首行卡片间距 |
| `FLOW_STAGE_GAP` | 28 | 相邻阶段块（含同波次块）垂直间距 |
| `FLOW_CONNECTOR_INSET` | 4 | 连接线两端各内缩，线长恒 28−8=20 |
| `FLOW_ARROW_SIZE` | 8×8 | `viewBox 0 0 8 8`、`refX=8 refY=4`，两套 marker（done/undone） |
| 阶段块高 `H` | `36 + 8 + rows*56 + (rows-1)*6`（`rows = max(1, ceil(count/cols))`） | 1 卡 100；2 卡单列 162；3 卡单列 224 |
| 阶段块位置 `y` | 首个 12；其后 `y += H + 28` | 高度随内容，不固定 600 |
| 卡片位置 | `x = 12 + col*(cardW+6)`，`y = stage.y + 36 + 8 + row*(56+6)` | 行优先 row-major；`stage.nodes[k]` 顺序即 Tab 序 |
| 圆角 | 阶段头 `radius-sm 8px`；序号徽标 `radius-xs 4px`；数量徽标 `999px`（胶囊） | r75 原值 |
| 阶段头内边距/间隔 | `padding: 0 10px`；`gap: 6px`；序号徽标 `min-width 26px; height 18px; padding: 0 4px`；数量徽标 `height 18px; padding: 0 6px` | r75 原值；数量徽标 `flex-shrink: 0` |
| 阶段名字号 | `font: var(--dsw-font-xs-13, 13px/20px sans-serif)`；`font-weight: 600`；单行 `text-overflow: ellipsis`（`min-width:0; flex:1`），`title={stage.name}` | 禁止 `font-size: var(...)`；r75 写法 |
| 序号徽标字号 | `font: var(--dsw-font-xxxs-11, 11px/16px sans-serif)`；`font-weight: 600` | 视觉隐藏于 a11y（见 §7） |
| 数量徽标字号 | `font: var(--dsw-font-xxs-12, 12px/18px sans-serif)`；`font-weight: 500` | 仅 `count > 1` 渲染 |
| 卡片字号 | 标题 `font: var(--dsw-font-xs-13, 13px/20px sans-serif)` 600；meta（时长/状态/依赖/`↗`）`font: var(--dsw-font-xxs-12, 12px/18px sans-serif)` | r75 原值 |
| 卡片细节 | 左竖条宽 3px；状态胶囊 `max-width: 76px`；依赖徽标高 16px（`↑N`，仅 pending>0 用 warn 色，否则次级）；`↗` 占位 16px，不可点时 `visibility:hidden` | r75 原值 |
| 卡片内边距 | 沿用 r75（左竖条 3px + 内容区；`padding` 等不改） | 不重新发明 |
| 阶段头/卡片内容高 | 头 36 + 卡 56×rows + 6×(rows−1) + 8 | 不新增行 |
| 连接线 | 宽 2px；实线 `stroke-dasharray: none`；虚线 `6 4`；色见 §5.2；`pointer-events:none` | r75 原值 |
| 动效 | 仅状态变化 150–200ms（卡片 hover/focus/active 既有过渡沿用 r75），不对阶段块位置/增删做位移动画（新增/消失直接重排） | 见 §8 状态矩阵 |

**320px 窄宽取舍**：320px 视口下右栏内容宽约 296px（算例 `W=296`）：`C=272`、`cols=1`、`cardW=272`。因此：

- 阶段块永远单列；`×N` 数量徽标与角色名同一行，角色名 `flex:1; min-width:0; ellipsis`，徽标不收缩、不换行；超长角色名 `title` 给全名（r75 既有）。
- 卡片标题单行截断并 `title` 全标题；角色前缀、状态胶囊、`↑N`、`↗` 不换行；依赖徽标与 `↗` 放不下时按 r75 既有收缩顺序（不新增规则）。
- 同波次多角色块改为**上下堆叠**（每块间隔 28px），不再有「同一行左右并排角色」；320px 下主要靠「阶段序号连续 + 同名重复时序号递增 + 跨波连线」读出重复与先后。
- 点击命中区：唯一可点控件是卡片 `button`（整卡 `cardW×56`，最小 240×56 ≥ 24×24）；阶段头、图例不可交互；无新增控件需要伪元素扩命中区。
- 窄宽溢出处理：下方 `W<240` 按 240 画并由外层横向滚动（r75 不变）；320px 路径内不产生横向滚动（单列卡片 272px 均落在 296px 内）。
- 320px 取值复核（3 个连续阶段块，各 2/1/2 卡，`W=296`）：`H=[162,100,162]`、`y=[12,202,330]`、总高 `504`；`cx=148`，连接线 `M 148 178 L 148 198` 与 `M 148 306 L 148 326`；单块内卡片 `x=12, w=272`、`y=stage.y+44` 与 `stage.y+106`；无重叠、无裁切。

### 6.3 断点（沿用 r75）

| 条件 | 结果 |
|---|---|
| `W < 240`（外层更窄） | 内部按 `W=240` 绘制，由外层横向滚动；`C=216`、`cols=1`、`cardW=216` |
| `W ∈ [240, 509]`（`C ∈ [216, 485]`） | 单列，`cardW = C`；通常 `296/320` 在此区间 |
| `W ≥ 510`（`C ≥ 486`） | `cols = floor((C+6)/246)`；`W=510` 起双列 `cardW=240`；`W=760 → C=736 → cols=3、cardW=round2((736-12)/3)=241.33` |
| `≥ 510` 更高宽 | 每增约 246px 多一列；每块内卡片 row-major 填充 |

以上数值为 r75 已验证公式；r78 不改宽高/列/卡片尺寸，只让「块」的数量随时间波次增加——总高度自然增加，外层滚动，不压缩卡片。

### 6.4 阶段头、图标、序号、×N、卡片内容

- 阶段头（不可交互，只读）：`[data-flow-stage-head]`，`role="heading"`、`aria-level=3`，`aria-label` 沿用 r75 模板：`阶段 ${displayIndex}：${name}，共 ${count} 个任务${allDone ? '，全部完成' : ''}`；内部序号徽标/图标/名字/数量徽标 `aria-hidden=true`。`allDone` 只影响连接线颜色（以及该 `aria-label` 的「全部完成」后缀），不改变阶段头颜色。
- 序号：全局两位起 `01,02,…`，≥100 三位 `100,101…`；同角色跨波次序号递增（如 `01 后端工程师` / `03 后端工程师`），这是用户读出「同一角色后来再次出现」的主要线索。
- 图标：`flowStageIconOf(first.roleId, roleKey)` —— **第二参必须传 `roleKey`（`roleId ?? roleName ?? FLOW_ROLE_FALLBACK`），不得传复合 `stage.key`**。六类映射沿用 r75：`prd-writing/pm/docs → doc`、`ui-ux-design/designer → design`、`architecture/architect/implementation/dev/frontend/frontend-ui/backend/backend-api/data-modeling/devops-release/security-audit → code`、`testing/qa → check`、`review/reviewer → review`、其余 → `generic`。回归点：无 `roleId`、`roleName='review'` 时仍得 `review` 图标（若误把 `0:review` 当查表键会退化为 `generic`）。
- ×N：仅 `count > 1` 时渲染 `×${count}`（`data-flow-stage-count`）；`count === 1` 不渲染（不是 `×1`）；`count` 只算本波本块。
- 卡片内容与点击（沿用 r75）：`button type="button"`、`data-flow-node`、`data-flow-stage={stage.key}`、`data-flow-stage-index`、`data-flow-row`、`data-flow-col`；标题行 = `cell.roleText · 标题`（角色前缀在 r71 保留；`title` 全量）；meta = 时长 + 状态胶囊 + `↑N`（`upstreamPending`）+ `↗`（可跳成员时显示，否则占位隐藏）；`title`/`aria-label` 由 `flowNodeViewOf` 与既有依赖摘要拼装，含「上游」摘要；点击调 `onSelectTask(node.id)`，键盘 Enter/Space 由原生 button 触发。`data-flow-stage`、`data-flow-stage-index` 的**值**随新 key/index 改变，属性名与语义不变。

### 6.5 算例（任务卡给出的目标形态，`W=296`）

计划：`t1 后端工程师[0,10)`（done）、`t2 后端工程师[5,15)`（done）、`t3 测试[20,30)`（done）、`t4 后端工程师[40,50)`（running）、`t5 后端工程师[35,45)`（done）；计划顺序 t1,t2,t3,t4,t5。

| 波次 | 波内任务 | 阶段 key | 序号 | 显示名 | count | allDone | y / H |
|---|---|---|---|---|---|---|---|
| 0 | t1,t2（重叠） | `0:dev` | 01 | 后端工程师 | 2 | true | 12 / 162 |
| 1 | t3 | `1:qa` | 02 | 测试 | 1 | true | 202 / 100 |
| 2 | t5,t4（重叠；块内按开始时间 t5 先） | `2:dev` | 03 | 后端工程师 | 2 | false | 330 / 162 |

- 阶段序列 = 后端工程师[任务1、任务2] → 测试[任务3] → 后端工程师[任务4、任务5]；总高 `504`。
- `stageLinks`：`{ key:'0:dev->1:qa', fromIndex:0, toIndex:1, d:'M 148 178 L 148 198', upstreamDone:true }`、`{ key:'1:qa->2:dev', fromIndex:1, toIndex:2, d:'M 148 306 L 148 326', upstreamDone:true }`（若 t3 pending 则第二条 `upstreamDone:false` 虚线）。没有 `0:dev->1:qa` 之外的波内线。
- 图例只渲染一次；若只有波0 或全计划无时间（单波）→ `stageLinks=[]`、无图例、`canvasLabel` 不带线型后缀。
- 同计划若给 `t1..t5` 都加 `ms=0`（零时长）或全部去掉时间：前者仍按同一时刻点划波（t1/t2 同刻 0、t5 35 等，需具体时间），后者退化为单一波次 `0:dev`[t1,t2,t4,t5] 与 `0:qa`[t3]，无连接线——「重复出现」只在数据具备时间分隔时发生。

---

## 7. 状态矩阵（空 / 加载 / 有数据 / 失败 / 禁用）

> Owner 约定：`FlowCanvas` 只持有「空计划」与「有数据」两态的渲染（r75 既有分支，不改）；**加载 / 失败 / 禁用由挂载面（`HistoryTab`、`TasksTab`、`LibraryPage`）持有**。挂载面在加载中或请求失败时**不得渲染 `FlowCanvas`（也不得把空 flow 传给画布显示空态）**，否则用户会把「加载中/失败」误读成「计划里还没有任务」。实现方须核对该三处挂载面既有逻辑满足此契约；不满足只在挂载面补，不改 `FlowCanvas` 接口。

| 控件/区域 | 空 | 加载 | 有数据 | 失败 | 禁用 |
|---|---|---|---|---|---|
| 画布 `[data-region="task-flow"]` | `layout.nodes.length===0` → 仅 `<p data-flow-empty>`「计划里还没有任务，落盘后这里会按阶段列出任务」；无 svg/阶段/图例 | 挂载面既有加载态（skeleton/「加载中」），**不渲染 FlowCanvas** | `layout.nodes.length>0` → 渲染 svg[data-flow-edges]（若有线）+ 阶段块 + 卡片；`section` 角色/aria 由 FlowCanvas 既有逻辑给 | 挂载面在画布位置显示既有错误态 + 重试按钮；**不显示空态**；FlowCanvas 不渲染 | 不适用：画布无禁用分支、无禁用样式；只读展示 |
| 阶段头 `[data-flow-stage-head]` | 不渲染 | 不渲染 | 每块一个；`aria-label` 如模板；`count>1` 显示 `×N`，否则不显示徽标；`allDone` 仅影响 aria 后缀与后续连线；角色名 `title` 全名 | 不渲染 | 不适用：非交互，不可禁用；不进入 Tab |
| 卡片 `button[data-flow-node]` | 不渲染 | 不渲染 | 每任务一张；状态胶囊/左竖条按 `flowNodeViewOf`（pending/running/done/failed/cancelled 映射沿用 r75）；hover 背景、`:focus-visible` 2px 轮廓、`:active` 既有反馈；点击/Enter/Space → `onSelectTask(id)`；`title`/`aria-label` 完整 | 不渲染（失败由挂载面错误态承载，不把失败画成空计划或可点空卡） | 不适用：卡片始终可点（无 disabled 属性）；`onSelectTask` 未提供时沿用 r75 现状 |
| 卡片内状态（数据态） | — | — | `done` / `running` / `pending` / `failed` / `cancelled` 等由 `flowNodeViewOf` 的既有标签/色调显示；失败任务所在波次 `allDone=false`，其后的连线默认虚线；不改变排序或阶段归属 | — | — |
| 连接线 svg path | 无 | 不渲染 | 仅 `stageLinks.length>0` 时渲染；`upstreamDone=true` 实线 success；否则虚线 `6 4` secondary；`data-flow-stage-link`、`data-upstream-done`、marker-end 沿用；指针穿透 | 不渲染 | 不适用 |
| 图例 `[data-flow-legend]` | 不渲染 | 不渲染 | 仅 `stageLinks.length>0` 渲染一条；`title` 与两段 span 用 §5.3 新文案；纯文本不可交互 | 不渲染 | 不适用 |
| 加载/失败/空 的区分 | 空是「请求成功且计划确为 0 个节点」，有明确 `data-flow-empty` 提示 | 加载有挂载面独立文案，不是空态文案 | 卡片/阶段/线 | 失败有挂载面独立错误文案 + 重试动作，不是空态 | 无禁用分支 |

**交互补充**：整个图只有卡片可聚焦；Tab 顺序 = `layout.nodes`（波次→块→行优先卡序），焦点不落到阶段头/图例；鼠标点击卡片与键盘等价；不新增任何「假乐观」状态（本图只读，无写操作）。破坏性操作不在此区域（无）。加载/失败/禁用三态不靠「仅颜色差异」承担：加载有骨架/文案、失败有错误文案+重试、禁用不存在（标注不适用）。

---

## 8. 退化与边界汇总（验收逐条核对）

| 场景 | 期望 |
|---|---|
| 空计划 `nodes: []` | 返回 `{ width: W, height: 0, nodes: [], stages: [], stageLinks: [] }`；画布只显示空态文案；不产生波次 |
| 单任务 | 单波单块：`key='0:<roleKey>'`、`displayIndex='01'`、`count=1`、无 ×N、`H=100`、无连接线/图例；`canvasLabel` 无箭头后缀 |
| 全部无时间 | 唯一波次（index 0），按角色首次出现块序；同角色只出现一次（退化为 r75 角色分组）；`key` 带 `0:` 前缀；无连接线 |
| 部分无时间 | 定时波次在前，无时间任务作为一个末尾波次追加；若与前面同角色，该角色在末尾再出现一块（重复），有跨波连线；无时间波内多角色块之间不画线 |
| 待开始（pending）有 `startAt` | 按时间归波；状态不参与波次；结束时间缺失用 `startAt` 或 `ms` |
| 待开始无 `startAt`、无时间 | 归末尾无时间波；与 `done` 但无时间的任务同波按同一规则处理 |
| 依次串行（每次后一任务 `start == 前一任务.end`） | 每个正时长任务各自一波；同角色时画出多个同名块（序号不同、中间有连接线）；不合并 |
| 并行/重叠（含链式） | 连通分量并为一个波次；同角色多卡归一块；块内按开始/结束/计划序排序 |
| 同刻零时长任务 | 首个开即时波次 `[t,t]`，同刻后续零时长/正时长并入；不产生多个单卡波次 |
| 零时长落在正时长内部 / 上边界 | 内部分入该波；上边界归下一波（与「先后脚」一致） |
| 负时长 / `endAt<startAt` / 负 `ms` | `flowEndOf` 钳制为 start 的零时长；按零时长规则；不产生负区间 |
| 无角色（无 `roleId`/`roleName`） | `roleKey='角色未记录'`；块名「角色未记录」；图标 `generic`；同波合并、跨波重复 |
| 同名不同 `roleId` | 以 `roleId` 为准各成一块（可同波，顺序按各自首次出现的计划序）；块名可同；key 不同；不合并 |
| 同 `roleId` 不同 `roleName` | 同波合并为一块（key 用 `roleId`）；块名取块内排序后首卡的 `roleName`（r75 规则）；图标用 `roleId` |
| 同角色相邻波次 | 不合并为一块；两个块、两个序号、key `w:dev` 与 `w+1:dev`；中间一条跨波线 |
| 未知 `roleId`（如 `unknown-role`） | 图标 `generic`（不再看 roleName）；已知 `roleId` 命中时忽略 roleName；`roleId` 缺失时按 `roleName` 查表（§6.4） |
| 全部取消/跳过 | `allDone=false`（仅 `status==='done'` 计完成）；所在波次为源的连线虚线；阶段块正常渲染（不隐藏） |
| 跨波依赖 / 反向依赖 / 自环 / 悬空边 | 边只影响卡片 `upstream`/`upstreamPending`（r75 规则），不影响波次、块序、连接线；`upstreamPending` 只计 `upstreamDone===false` 的边且去重规则沿用 r75 |
| 宽高断点 | `W<240` 按 240 画并横向滚动；`240–509` 单列；`≥510` 多列（每列 ≥240）；同波多角色块上下堆叠，不并排 |
| 320px | `W=296 → C=272、cols=1、cardW=272`；长名截断 title；按钮 ≥24px；无重叠/无裁切/可点 |
| 大量任务（100+ 阶段） | 序号三位 `100`；高度累加不封顶；性能上 `flowLayoutOf` 仍为线性扫描 + 稳定排序（`O(n log n)`），无回溯 |
| FlowCanvas 挂载 | 三挂载面只传 `flow`/`onSelectTask`（+既有成员跳转 props），不新增入口；`FlowCanvas` 只改 4 处文案；样式/CSS 选择器不改 |

---

## 9. 测试迁移清单（旧断言 → r78）

> 原则：**不删覆盖**。凡 r75 断言「阶段按角色首次出现」「阶段内排序」「几何/连接线/宽列」的用例，优先**重设夹具时间窗**让旧几何/分组意图在新规则下仍成立（多数仅 key 加 `wave:` 前缀），再为 r78 新增波次/重复专项。测试夹具从「零时长不同 startAt」改为「同一目标阶段成员共享/重叠时间窗、相邻阶段首尾相接或留空档」即可保留旧数值。以下逐文件列出已定位的改动点；迁移时以 `node --test test/<file>.test.ts` 定向验证。

### 9.1 `test/r75-vertical-flow-layout.test.ts`

| 旧位置 | 旧断言（摘要） | r78 迁移 |
|---|---|---|
| `:97`（`:109` 附近 key） | 阶段 key `['qa','dev','r1','r2','角色未记录']`，首次出现顺序 | 夹具改为同一重叠窗（如 q1/q2 `[1000,9000)`、d1/d2 `[1000,9000)`、r1/r2 `[1000,9000)`、anon1/anon2 `[1000,9000)`，保持计划顺序不变）→ 单波 key `['0:qa','0:dev','0:r1','0:r2','0:角色未记录']`；另加断言：原始分散时间下同角色分别成块（重复出现） |
| `:114`（roleId 数组） | `['qa','dev','r1','r2',undefined]` | 上述单波夹具下 roleId 数组**保持原值**；`r1/r2` 无 roleId 时 `stage.roleId` 省略字段（沿用）；新增跨波同 roleId 两块、同 roleName 不同 roleId 两块断言 |
| `:123` count/allDone | `['done-stage',2,true],['mixed',2,false],['cancelled',2,false]` | 每组同角色两任务给同刻零时长或重叠时间窗并错开波次起点（如 done-stage 两任务 startAt 均 1、mixed 均 100、cancelled 均 200；零时长同刻即时波次规则）→ key `['0:done-stage','1:mixed','2:cancelled']`，count/allDone 不变 |
| `:140`（11/100 序号） | 每个任务不同 startAt `i`，期望 11/100 个阶段与 `displayIndex='100'` | 零时长不同 startAt 仍是每任务一波 → 阶段数、`displayIndex` 断言不变；只把 key 断言（如有）加 `w:` 前缀 |
| `:148` 图标 | `layout.stages[0]!.icon==='check'`（qa 单节点） | 单节点 key 变 `0:qa`、图标仍 `check`；新增：`roleId:undefined, roleName:'review'` → 图标 `review`（防误用复合 key）；`roleId:'unknown-role', roleName:'qa'` → `generic`（roleId 已给时不再看 roleName，沿用 r75） |
| `:187` 块内排序 | 7 卡同块顺序 `['early','msFallback','tie1','tie2','late','untimed1','untimed2']` | 定时 5 卡重设重叠窗（例：early `[500,9500)`、late `[1000,9000)`、tie1/tie2 `[1000,2000)`、msFallback 用 `ms:500`→`[1000,1500)`）→ 块 `0:dev` 顺序 `['early','msFallback','tie1','tie2','late']`；无时间两卡归 `1:dev` `['untimed1','untimed2']`；展平顺序与旧断言完全一致。partial：timed 归 `0:dev`、noTime 归 `1:dev`，展平仍 `['timed','noTime']` |
| 几何用例 `[1,3,2]` / `[1,1,3,1,1]`、列数/宽高断点（`flowWithCounts`） | 期望阶段数、卡数、H、y、列数、卡片坐标 | `flowWithCounts` 改为：同阶段任务共享同一 `startAt`（同刻零时长 → 同波同块），阶段间 startAt 递增且大于前一阶段区间（如 `i * 1000`）→ 阶段数/卡数/H/y/card 坐标/列数全部保持原数值；key 期望由 `<role>` 加前缀为 `0:<role>`、`1:<role>`… |
| `:316` 连接线 | 期望 2 条 `a->b`、`b->c`；`upstreamDone=from.allDone`；`d` 常量；`stageLinks.length = stages.length-1` | 夹具重设为 3 波：a 波两块卡 `[0,10)`（同角色 a 2 卡）、b 波两块卡 `[20,30)`、c 波 `[40,50)` → 阶段 `0:a`、`1:b`、`2:c`，H 162/162/100、y 12/202/392、`d` 仍 `M 148 178 L 148 198` 与 `M 148 368 L 148 388`；`key` 改 `0:a->1:b`、`1:b->2:c`；`upstreamDone` 改按**整波**（a 波两卡全 done 才 true；测试状态对应设置）；`stageLinks.length === waves-1`。奇数宽 241 用例保留 `M 120.5 116 L 120.5 136`（两波）。新增：同波两角色块（`stages.length=2` 但 `stageLinks=[]`）；同波 a(未完成)+b(完成) 后接 c 波 → 连线 `0:b->1:c`、`upstreamDone=false`（整波判定，反例） |
| `:361` 依赖 | 阶段 key `['dev','qa']`；反向 `['qa','dev']`；`links.length=1`；`upstream`/`upstreamPending` 断言 | 重设时间：n1/n4 dev `[0,10)`、n2/n3 qa `[20,30)` → key `['0:dev','1:qa']`，link `0:dev->1:qa`、`upstreamDone=false`；反向夹具 early qa `[0,10)`、late dev `[20,30)` → `['0:qa','1:dev']`；卡片 upstream/pending 断言原样。新增跨波依赖仍不新增线/不改序用例可由新文件承载 |
| `:493` `flowStartOf`/`flowEndOf` | 不变 | 不改（r78 直接复用） |

### 9.2 `test/r75-vertical-stage-flow.test.ts`（QA 独立验收）

| 旧位置 | 旧断言 | r78 迁移 |
|---|---|---|
| `:248` 阶段序/阶段数/count/name | 两角色序列旧期望 3 阶段 `['prd-writing','dev','testing']`、count `[2,2,1]` | 给成员重叠时间窗并分波：t1/t3 prd-writing `[0,10)`、t2/t4 dev `[20,30)`、t5 testing `[40,50)` → key `['0:prd-writing','1:dev','2:testing']`，count 仍 `[2,2,1]`、名字/图标/高度数值不变；另加一组保留原顺序时间（t1 10,t2 20+4s,t3 30,t4 40,t5 50）的新期望：5 波 `['0:prd-writing','1:dev','2:prd-writing','3:dev','4:testing']`，count 全 1（验证重复出现） |
| `:269` 块间距检查 | 遍历阶段对，报错文案「…与上一阶段…」 | 逻辑不用改；报错文案属测试输出可保留「上一阶段」或更新为「上一阶段块」，不影响产品 |
| `:291` 多列宽列 | 4 任务多列（implementation w0/w2 等） | 重设时间让「同块成员重叠、异块不相邻重叠」（按期望块分组给时间窗）→ key 加 `w:` 前缀，列数/卡片坐标/高度数值按旧公式保留；不要依赖零时长不同 startAt |
| `:400` 连接线（源阶段完成/未完成、虚线） | 期望 links 数 = 阶段数−1；依 `from.allDone` | 改为有 ≥2 波的夹具：links 数 = 波次数−1；同波多块时 `0` 条；`upstreamDone` 按整波；`d`、stroke、dasharray 断言沿用；补充「上一波次最后一块 done 但另一块未 done → 虚线」 |
| `:522` 渲染/×N/aria | 旧样本阶段数/计数/key | 样本按新时间窗保持相同块数/计数，key 前缀更新；DOM/aria 结构断言不变；aria-label 中「阶段」后序号/名字/count/allDone 由新布局取 |
| `:736` 空态/单阶段 | 空对象；单节点无连接线；空态文案 | 不变；单节点 key `0:<role>`（如断言 key 则加前缀）；空态文案不改 |
| `:780` 全取消连线 | c1/c2 qa、c3 review 顺序时间 → 旧阶段 qa/review；连线数旧 = 阶段数−1 | 重设 qa 两卡同波 `[0,10)`、review `[20,30)` → `0:qa`(2)、`1:review`(1)；或保留原时间 → 3 波 `0:qa`、`1:qa`、`2:review`；链接数=波−1=1 或 2，`upstreamDone=false`，虚线/颜色断言不变 |
| `:820-822`、`:927`、`:931` 图例/aria 文案 | `实线 = 上一阶段全部完成` 等精确字符串 | 更新为 `上一波次` 4 处完整文案（§5.3）；有连线夹具才断言图例存在 |
| `:831` 无时间退化 | 单阶段 + 节点顺序 `['n4','n3','n1','n2','n5']` | 重设 n4/n3 重叠为波0，无时间 n1/n2/n5 为波1 → 阶段 `0:dev` `[n4,n3]`、`1:dev` `[n1,n2,n5]`（`stages.length=2`）；或保留原时间 → 3 阶段 `0:dev`[n4]、`1:dev`[n3]、`2:dev`[n1,n2,n5]；展平顺序仍同旧 |
| `:880` 键盘/Tab 顺序 | 依旧 layout.nodes 顺序 | 用新夹具重新推导 `layout.nodes` 顺序后断言 Tab 顺序 = 展平序；焦点进入/归还、Enter/Space 触发断言不变 |
| `:951` 三挂载面契约 | 只传 flow/onSelectTask | 不变 |

### 9.3 `test/r16-flow-canvas.test.ts`

| 旧位置 | 旧断言 | r78 迁移 |
|---|---|---|
| `:127` 布局顺序 | 无时间 3 角色 key `['pm','dev','qa']`、count `[1,2,1]` | 无时间单波：key `['0:pm','0:dev','0:qa']`，顺序/名字/count/图标/坐标公式不变 |
| `:181` 连接线 | 无时间两阶段 pm/dev → 1 条线 `pm->dev` | 无时间时同波无连线 → 重设时间使 pm 在波0、dev 在波1（各给非重叠区间），断言 `0:pm->1:dev`；单独加「同波 pm/dev 无连线」。单节点无连线用例（`:205`）不变 |
| `:492` 画布 aria | 多角色无时间夹具的 aria/图例断言 | 改为 2 波夹具（或有线样本）：`canvasLabel` 新后缀「上一波次」；图例 title/两段文案更新；单波夹具断言无后缀、无图例；阶段 key 动态比较处不硬编码旧式 |
| `:537-540` 图例 | title/两段 span 精确字符串（上一阶段） | 更新 4 处文案（§5.3） |
| `:650` 源码图例断言 | `/实线 = 上一阶段全部完成；虚线 = 上一阶段未全部完成/` | `/实线 = 上一波次全部完成；虚线 = 上一波次未全部完成/` |
| `:708` 连接线样式 | 未完成虚线、上一阶段全完成实线 success + 箭头两色 | 用 2 波夹具；颜色/线型断言不变；增加整波判定反例 |
| 其他 | DOM 钩子/结构断言 | 不变（只 key 值/文案变化） |

### 9.4 `test/r52-flow-clarity.test.ts`

| 旧位置 | 旧断言 | r78 迁移 |
|---|---|---|
| `sampleFlow`（`:71`）+ `:89` 等阶段断言 | `nodeOf` 用递增计数器生成首尾相接的 1 分钟任务 → 旧 5 阶段（pm[1], dev[3], qa[2], review[2], ops[2]）；阶段序 = 首次出现 | 重构 `sampleFlow` 为按角色分波的显式时间：t1 pm `[0,10)`、t2–t4 dev `[10,20)`（三者重叠）、t5–t6 qa `[20,30)`、t7–t8 review `[30,40)`、t9–t10 ops `[40,50)`（单位分钟）→ 5 波各一块，key `['0:pm','1:dev','2:qa','3:review','4:ops']`、count `[1,3,2,2,2]`、H 仍 `[100,224,162,162,162]`、y 与连接线几何与旧数值一致；旧阶段数/名字/列覆盖保留 |
| `:267` 打乱阶段内出现顺序 | 全无时间，key `['ops','dev','pm']`、count `[2,1,1]` | 仍单波，key `['0:ops','0:dev','0:pm']`、count 不变 |
| `:285-298` 连接线样式/图例源码 | 虚线/实线样本及「上一阶段」文案 | 新 sample 后连接线语义仍取各波（单块）allDone，线段几何不变；源码文案改「上一波次」 |
| 各宽度循环（240/296/320/509/760/1000） | 阶段/卡片顺序、无重叠、断点 | 新夹具下逐宽度重算期望；断点数值公式不变 |

### 9.5 `test/r70-flow-timeline.test.ts`

| 旧位置 | 旧断言 | r78 迁移 |
|---|---|---|
| `:146` 首例（a1/b1 9:00，a2 11:00，各 10min） | pm[t1,t5] 旧 2 阶段 → 期望阶段名/计数 pm[2],dev[1] | 新：波0 `[9:00,9:10)` 两块 `0:pm`[a1]、`0:dev`[b1]；波1 `1:pm`[a2] → 3 阶段，名称 `['产品经理','开发','产品经理']`、count 全 1；`stageLinks` 1 条 `0:dev->1:pm`（上一波整体是否 done 决定颜色）；若要保留同角色同波 2 卡，把 a2 调到 9:05 |
| 第二例（n4/n5 9:00；n2 10:00；n1/n3 无时间） | 旧单阶段 dev 5 卡（含无时间靠后） | 3 波 3 块：`0:dev`[n4,n5]、`1:dev`[n2]、`2:dev`[n1,n3]（key `0:dev`,`1:dev`,`2:dev`，count `[2,1,2]`）；展平顺序仍 `['n4','n5','n2','n1','n3']`；若希望无时间与定时同块，可改为 n1/n3 有重叠时间——但应保留无时间例，另加 |
| `:207` 依赖/连接线 | 基于默认 10 分钟时长的阶段/线断言 | 阶段 key 加前缀；按新波次重算 `links`（条数=波−1，键 `from->to`）；依赖计数断言不变 |
| `:240` 回退链（全部无时间） | 单阶段 key `['dev','角色未记录']` | 仍单波：key `['0:dev','0:角色未记录']`，顺序/节点不变；补 `roleId:''` 等空字符串 key 行为与 r75 相同的断言 |
| `:260` 同 key 分组 | 全无时间 key `['fe','be']`、fallback `['角色未记录']` | 单波 key `['0:fe','0:be']`、`['0:角色未记录']`；count/节点序不变 |
| 确定性 `/ 阶段序只由首次出现决定` 标题 | 说明文案 | 改述：全局阶段序 = 波次时间序 → 波内首次出现序；同输入 deepEqual 断言保持 |

### 9.6 `test/r71-flow-timeline-fix.test.ts`

| 旧位置 | 旧断言 | r78 迁移 |
|---|---|---|
| `:126` 块内排序（late、none1、sameA、sameB、early、none2） | 单阶段期望顺序 `['early','sameB','sameA','late','none1','none2']` | 定时四卡重设重叠窗：early `[0,6)`、sameA `[2,5)`、sameB `[2,4)`、late `[3,4)`（相对分钟）→ `0:dev` 顺序 `['early','sameB','sameA','late']`；无时间两卡 `1:dev` `['none1','none2']`；展平同旧。若原夹具含更多角色字段，按其实际 roleId 分组断言 |
| `:160` 7 节点网格 | 单阶段 dev 4 + qa 3 两块、7 卡多列网格 | 重设时间使 7 卡全落入同一波（如 start 递增但 duration 足以互相重叠），角色交替不变 → key `0:dev`、`0:qa`，count 4/3；各宽度列数/卡片不重叠断言保留 |
| `:201-236` 线型/颜色/文案 | 两阶段夹具与「上一阶段」文案（含 `canvas`/源码断言） | 用 2 波夹具保线型颜色断言；文案改「上一波次」4 处（`:235-236` 等） |
| `:244` 长间隔几何（`geomOf(oneMinute)`、30 天、180 天、longTask） | 旧：30 天与 1 分钟几何相等、longTask 与短任务几何相等 | 新规则下 1 分钟例（t1 `[S,S+5m)`、t2 `[S+1m,S+3m)`，不同角色）→ 同波两块、无连线；30 天/180 天 → t2 起点远在 t1 之后 → 2 波各一块、1 条连线（且两者互相几何相等，因为时长差不进几何）；`longTask` 单 t1 仍与短任务几何相等。迁移：断言 `geom(30d) deepEqual geom(180d)`、`geom(1min)` 与它们阶段数/连线数不同；或改 `make` 让 t1.endAt 覆盖 t2.start（如 t1.endAt = t2.start + 1min）使三者同波、保留旧相等断言，另加远间隔用例 |
| `:280+` 确定性/角色首次出现说明 | 旧描述/期望 | 改述波次规则；阶段 key 加前缀 |

### 9.7 `test/viewmodel.test.ts`

| 旧位置 | 旧断言 | r78 迁移 |
|---|---|---|
| `:1135` 流程布局首例（t1 dev[0,20]、t2 qa[25,30]、t3 dev 无时间、t4 dev[20,30]、t5 dev[10,15]，分钟） | 旧 2 阶段 `dev`(4卡)、`qa`(1卡)，旧 height 与连线 | 新：波0 `[0,20)` → `0:dev`[t1,t5]（t1 start0, t5 start10）count 2，H=162、y=12；波1 `[20,30)` → 块序按计划首次：t2 qa（planIndex 1）→ `1:qa` 1 卡 H=100 y=202；t4 dev（planIndex 3）→ `1:dev` 1 卡 H=100 y=330；波2 无时间 → `2:dev`[t3] y=458 H=100；总高 `570`。`stageLinks` 2 条：`0:dev->1:qa`（y 178→198，`fromIndex 0 → toIndex 1`）、`1:dev->2:dev`（y 434→454，`fromIndex 2 → toIndex 3`）；同波 `1:qa` 与 `1:dev` 之间（index1→2）无线。`upstreamDone` 按波0/波1 整波 done 判定。若该用例原意只验证分组与排序，也可重设时间为 3 波各单角色保旧 2 阶段结构，但应另加本 r78 结构断言 |
| `:1173` 几何/高度算例（零时长不同分钟 a1；b1,b2,b3；c1,c2） | 旧 H `[100,224,162]`、y、卡坐标、连线常量 | 改 `flowOfRuns` 时间为按阶段首尾相接的正时长：a1 `[0,10)`、b1–b3 `[10,20)`、c1–c2 `[20,30)`（endMin 显式，同阶段共享重叠窗）→ 阶段 `0:a`、`1:b`、`2:c`，H `[100,224,162]`、y 12/140/392、旧连线几何 `M 148 116 L 148 136` 与 `M 148 368 L 148 388` 全部保留；key 加前缀。five 阶段同理 `[0,10)`、`[10,20)`… |
| `:1204` 列数/多列 | 3 个零时长 dev 任务（start 0/1/2）同阶段 3 卡 | 给同波重叠时间（如 3 任务均加 `endMin=10`，start 0/1/2）→ 单波 `0:dev` 3 卡，各宽度 cols/card 坐标断言原样；或改成 3 个不同波次分别断言（会失去多列覆盖，不推荐） |
| `:1267` key 分组（全无时间） | `['dev','qa','同名','角色未记录']` 及 count/allDone/icons | 更名键 `['0:dev','0:qa','0:同名','0:角色未记录']`；count `[2,1,1,1]`、allDone、图标断言不变；新增：`roleId` 缺失仅 `roleName:'review'` 得 `review` 图标（第 2 参 roleKey） |
| `:1310` 依赖（t1 dev[0,10]、t2 qa[5,15]、t3 dev[10,20]） | 旧 keys `['dev','qa']`、卡序、无连线 | 全部连通单波 → 块序 `['0:dev','0:qa']`（dev 首次出现 planIndex 0 先于 qa 1）；`stageLinks=[]`；卡片 `upstream`/`upstreamPending` 断言不变；如需连线覆盖移新文件 |
| 其余 flow 断言 | — | `flowStartOf`/`flowEndOf`/`flowRoleNameOf`/`flowStageIconOf` 单测不变；`flowNodeViewOf` 不变 |

### 9.8 其余命中测试与源码引用（逐条复核，不预期结构改动）

| 文件 | 位置/内容 | 处理 |
|---|---|---|
| `test/client-ui.test.ts` | `:1191-1199` 源码图例/aria 文案断言（「上一阶段」） | 更新为「上一波次」；`:1151-1180` 的 `data-flow-stage`/`data-flow-stage-link` 等源码模式断言不变 |
| `test/r16-styles.test.ts` | `:128-228` CSS 选择器/样式契约（阶段头、徽标、图标、名字、数量、卡片、线） | 样式/CSS **不改**，断言应原样通过；仅复核夹具不涉及数值布局 |
| `test/r19-flow-height.test.ts` | `:150-152` `data-flow-stage-count` 源码存在性 | 不改（FlowCanvas 不改该钩子） |
| `test/r54-library-drawer-jump.test.ts` | `:281-305` 单节点 flow 的阶段索引 `'0'`、单阶段 aria | 单节点无时间只 1 波 1 块 → index `'0'`、canvasLabel「阶段流程，共 1 个阶段、1 个任务，自上而下」均不变 |
| `test/client-contract.test.ts` | `:494` `FlowCanvas.tsx` 引用 `flowLayoutOf` | 不变（仍只从 viewmodel 取布局） |
| `docs/teamflow/2026-12-16-r75-vertical-stage-flow/*` | 历史 r75 文档 | 不回改历史文档；r78 文档说明取代关系 |

### 9.9 旧断言里必须改的硬编码值清单（实现方 grep 自查）

1. `data-flow-stage-key`/`stages[].key` 的旧式纯角色值（`'dev'`、`'prd-writing'`、`'qa'`、`'角色未记录'`）→ 必须带 `w:` 前缀；`stageLinks[].key` 旧式 `a->b` → `0:a->1:b`。
2. `stageLinks.length === stages.length - 1` 与 `upstreamDone === from.allDone` 的测试/注释 → 改为 `waves.length - 1` 与上一波次整体完成。
3. `上一阶段` 文案：`test/client-ui.test.ts:1196,1199`、`test/r16-flow-canvas.test.ts:500,537,539,540,650`、`test/r52-flow-clarity.test.ts:297,298`、`test/r71-flow-timeline-fix.test.ts:235,236`（以及 r75 阶段测试中的对应断言）→ `上一波次`。
4. 零时长不同 `startAt` 当「同阶段多卡」的夹具（r52 `sampleFlow`、r75 `flowWithCounts`、viewmodel 列数/几何、r71 网格）→ 改为同波重叠窗；否则同角色会被拆成多个 `×1` 阶段。

---

## 10. 新增测试计划：`test/r78-flow-role-recurrence.test.ts`

> 本任务只出计划，不落测试文件。建议直接 `node:test` + `node:assert/strict`，复用 `FlowView`/`FlowNodeView` 构造（可仿 `r75-vertical-flow-layout.test.ts` 的 `flowOf`/`nodeOf`，显式传 `duration:{text:'x',state:'done',startAt,endAt}` 或 `ms`）。每个用例带 `[data]` 用例 ID 对应本稿 §3.3 / §8。

### 10.1 波次算法与边界（断言 `stages.map(s=>s.key)`、count、`nodes.map(c=>c.node.id)`、links）

- T01 并行重叠：B1 → `['0:dev']`、count 2、无连线。
- T02 链式重叠：B2 → 单波 `0:dev` 3 卡；补 `c.start === wave.end` 边界单测（归新波）。
- T03 先后脚（正时长）：B3 → `['0:dev','1:dev']`，count `[1,1]`，`stageLinks=[{key:'0:dev->1:dev',d:'M 148 116 L 148 136',...}]`（W=296）。
- T04 零时长同刻：B4/B5 → 1 波、`0:dev` 2 卡；B6 内部分入单波；B7 上边界另起波 `['0:dev','1:dev']`。
- T05 全部无时间：B8 → 单波 keys `['0:dev','0:qa']`，`0:dev` 卡序 `[u1,u3]`，`stageLinks=[]`；与 r75 角色分组结果对比「同波合并、只出现一次」。
- T06 部分无时间：B9 → keys `['0:dev','1:qa','2:dev','2:qa']`；links 2 条 keys `['0:dev->1:qa','1:qa->2:dev']`；无 `2:dev->2:qa` 线；无时间波内块序由 planIndex 决定（把 u2 放 u1 前面重跑，顺序翻转）。
- T07 pending/状态不影响波次：B10/B11 → pending 有时间进波、无时间进末尾波；done/pending 混合只影响 `allDone` 与连线色。
- T08 负时长/非法时间：B13–B16 → 钳制零时长；`startAt=0` 合法；`NaN`/`Infinity`/`undefined`/`null`/非数字全归无时间。
- T09 任务卡示例：§6.5 计划 → keys `['0:dev','1:qa','2:dev']`、counts `[2,1,2]`、全部几何常量（y 12/202/330、H 162/100/162、总高 504、links 两条 d、keys、upstreamDone）；验证「后端工程师 → 测试 → 后端工程师」形态。
- T10 相邻同角色不合并：B3/B17 → 两块、序号 `01`/`02`、两块 name 同、key 不同；两卡 `stageKey` 分别指向各自块。
- T11 输出自检不变量：对所有用例断言 `stage.key` 全局 unique、`stage.index === i`、`displayIndex` 补零、`toIndex === fromIndex+1`、每个 node 恰出现一次、总高 = 末阶段 y+H+12。

### 10.2 角色块顺序、key 退化、图标

- T12 同波多角色块序：B12（qa/dev 计划序交错）→ 按各角色首次 `planIndex` 排；块内按 `startAt/endAt/planIndex`（复用 r75 排序语义，不按角色名）。
- T13 同名不同 `roleId`：B23 → keys `['0:a','0:b']`、name 均「同名」、图标各自 roleId 决定；不合并。
- T14 同 `roleId` 不同 `roleName`：B24 → 单块 `0:dev` 2 卡；name 取块内排序首卡的 `flowRoleNameOf`（把两张卡的时间对调，断言 name 跟随首卡、合并关系不变——固化 r75 既有语义并让实现者知晓）。
- T15 无角色/未知角色/roleName 回退图标：无 `roleId` 无 `roleName` → `0:角色未记录` + `generic`；`roleId:undefined, roleName:'review'` → 图标 `review`（防误用 `0:review` 查表退化）；`roleId:'unknown-role', roleName:'qa'` → `generic`；`roleId:'dev', roleName:'任意'` → `code`。
- T16 空字符串 key（沿用 r75 `??` 语义）：`roleId:''` 不落到 roleName/兜底，键 `0:`，name 按 `flowRoleNameOf`；`roleId:null` 才看 roleName。
- T17 跨波同名重复的块名/图标/roleId 一致性：同 roleId 的 `0:dev` 与 `2:dev` 图标同、name 各自取首卡。

### 10.3 连接线/图例/颜色语义

- T18 单波多块无连线：同一波 qa/dev 两块 → `stages.length===2`、`stageLinks=[]`（防实现按阶段相邻连线）。
- T19 整波判定：波0 dev(pending)+qa(done) → 波1 c；source 阶段是 `0:qa`，`upstreamDone=false`（`0:qa.allDone===true` 但波未全 done）；把 dev 改 done → `true`。
- T20 线几何不变式：多波多块下逐条断言 `d`、`fromIndex = wave 最后一块 stage.index`、`toIndex = 下一波第一块`、`toIndex = fromIndex+1`、`to.y-(from.y+from.height)=28`、`upstreamDone` 与 `waves[w].entries.every(done)` 一致；W=296/241/320 的 cx 取整（148/120.5/160）。
- T21 图例/aria 文案：两波夹具渲染后 `legend.props.title === '实线 = 上一波次全部完成；虚线 = 上一波次未全部完成'`，两段文字；`canvasLabel` 含 `实线箭头表示上一波次全部完成，虚线表示未全部完成`；单波夹具无 `[data-flow-legend]`、aria 无箭头后缀；`FlowCanvas` 源码 grep 无「上一阶段」、含「上一波次」4 处（§5.3）；DOM 结构钩子不变（`data-flow-stage={stage.key}`、`data-flow-stage-link={link.key}` 等源码断言仍通过）。

### 10.4 宽高/断点/320px/纯函数

- T22 断点回归（新波次夹具）：某块 3 卡时 `W=296 → cols=1, cardW=272, rows=3, H=224`；`W=320 → C=296, cardW=296, cols=1, rows=3`；`W=509 → cols=1, cardW=485, rows=3, H=224`；`W=510 → cols=2, cardW=240, rows=2, H=162`；`W=240 → cols=1, cardW=216`；`W=100 → layout.width=240`。多阶段 y 逐块累加无重叠（`s[i].y === s[i-1].y + s[i-1].height + 28`）。
- T23 卡片/阶段头字段沿用 r75：`name`、`icon`、`displayIndex`、`headWidth/headHeight/width`、`cols/rows`、`allDone`、`stageKey/stageIndex`；`count===1` 时组件不渲染 `[data-flow-stage-count]`，`count>1` 文案 `×N`（渲染测试可用现有 JSX 求值辅助）。
- T24 100 波次：`displayIndex[99]==='100'`、keys `0:dev`…`99:dev`。
- T25 纯函数/确定性：同一输入两次 `deepEqual`；对 `flow` 与各 node 深冻结/深拷贝前后比较未变；输入顺序打乱（无时间同角色任务调换 node 顺序只改 planIndex 时）输出节点顺序随计划序变化、不出现随机/DOM 顺序依赖；不调用时钟（两次运行间隔取不同时刻结果相同）。

### 10.5 挂载面与回归护栏

- T26 空计划：`flowLayoutOf({nodes:[],edges:[],columns:0,rows:0}, 296)` 精确 deepEqual 空布局；FlowCanvas 输出空态文案且无 `[data-flow-legend]`。
- T27 三挂载面契约：静态源码断言 `HistoryTab`/`TasksTab`/`LibraryPage` 仍只通过 `flow`/`onSelectTask` 使用 FlowCanvas（r75 已有同类测试，保持通过）；并在挂载面测试中确认加载/失败时不渲染 FlowCanvas（若已有断言则只复核，不新增挂载点）。
- T28 旧规则不回归扫描（迁移后）：grep 测试断言里不再有旧式无前缀阶段 key（除专门验证 key 格式的用例），图例文案不含「上一阶段」。

### 10.6 建议实施顺序（给实现方）

1. 修改 `viewmodel.ts` 的 `flowLayoutOf`（§3 伪代码；新增私有 `Entry`/`Wave` 与内联比较器即可，不改导出类型、不动 `FlowStageView` 字段）。
2. 改 `FlowCanvas.tsx` 4 处文案（§5.3），运行 `test/r16-flow-canvas.test.ts`、`test/r52-flow-clarity.test.ts` 验证除文案外的行为。
3. 按 §9 逐文件迁移夹具与断言（先 `node --test test/r75-vertical-flow-layout.test.ts test/r75-vertical-stage-flow.test.ts test/viewmodel.test.ts test/r70-flow-timeline.test.ts test/r71-flow-timeline-fix.test.ts test/r16-flow-canvas.test.ts test/r52-flow-clarity.test.ts` 定向跑）。
4. 新增 `test/r78-flow-role-recurrence.test.ts`（§10，建议 ≥24 条断言用例）。
5. 收尾跑全量门禁一次：`pnpm typecheck`、`pnpm test`、`pnpm build`、双产物 import、`npm pack --dry-run`；若类型零变化、无样式改动，构建产物只反映上述两文件变更。

---

## 11. 交付前自检（对照角色清单）

- [x] 每个控件都有状态矩阵（§7：画布/阶段头/卡片/卡片状态/连接线/图例 × 空/加载/有数据/失败/禁用），并写明 owner 与等待时下一步（挂载面错误态+重试；空态文案；卡片点击跳转）。
- [x] 每个值可直接采用：§6.2 给出 token 公式、px 数值、字号简写；无「合适即可」。`FlowCanvas` 改动逐字给出（§5.3 4 处）。
- [x] 颜色语义固定：success/business/warn/danger/neutral 与线型一一对应，无新配色；正文 AA 对比度沿用 r75 既有配对与新文案（未新增组合，不虚报实测，见 §6.1）。
- [x] 破坏性操作：本区域只读、无破坏性操作；无二次确认需求（在状态矩阵与交互补充中写明）。
- [x] 禁用/失败/加载可分：加载/失败由挂载面以独立文案/骨架/重试承载，空态只在成功且 0 任务时出现；禁用不适用（无 disabled 分支）。
- [x] 窄宽 320px：§6.2 给出 W=296 → C=272/cols=1/cardW=272、算例与不重叠/不裁切/可点依据；断点表沿用 r75。
- [x] 交互暗示与命中区：唯一可点元素为原生 `button` 卡片（≥240×56，r75 已有 hover/focus/active），阶段头/图例非交互；可开合类控件无新增。
- [x] 算法/边界/连接线/退化/迁移/新测试计划齐备：§3–§10。
- [x] 不改产品源码：本稿只新增本设计文档。

## 12. 验收

```bash
test -f docs/teamflow/2026-12-17-r78-flow-role-recurrence/01-design.md \
  && grep -q '时间波次' docs/teamflow/2026-12-17-r78-flow-role-recurrence/01-design.md \
  && grep -q '重复' docs/teamflow/2026-12-17-r78-flow-role-recurrence/01-design.md \
  && grep -q 'FlowCanvas' docs/teamflow/2026-12-17-r78-flow-role-recurrence/01-design.md
```

（本任务在写入后实际执行并回报退出码。）

## 13. 未做与留给实现/验收的边界

- 本稿为设计规格，**未运行**宿主/无头浏览器渲染实测，**未验证** `flowLayoutOf` 修改后的测试与构建；实现方需按 §10.6 跑定向与全量门禁并回填证据。
- r75 历史文档不回改；迁移清单中「其余命中测试」（§9.8）以 grep 命中为依据，实现时以实际 diff 与逐文件重跑为准，不预期需要改样式。
- 图例文案 4 处改动是否可被测试按字面匹配，以 `FlowCanvas.tsx` 实际内容为准（r16/r52/r71/client-ui 的源码断言需同步迁移，见 §9.9 第 3 条）。
- 无障碍与 320px 真实渲染、对比度 `getComputedStyle` 实测沿用 r75 的待办；若实现方补测，按 r75 §2.4 记录证据与退路，不在本稿内声称已通过。
