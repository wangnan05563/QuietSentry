import { scanInjection } from "./injectionGuard";

export const TOOL_ALLOWLIST = [
  "get_live_snapshot",
  "get_latest_observation",
  "query_events",
  "get_event_detail",
  "get_scene",
  "draft_scene",
  "draft_scene_update",
  "submit_feedback",
  "get_device_status",
] as const;

export type ToolName = (typeof TOOL_ALLOWLIST)[number];

export type RefusalCode = "high_risk" | "identity" | "medical" | "out_of_scope" | "injection";

export interface Refusal {
  code: RefusalCode;
  message: string;
}

export interface RouteDecision {
  kind: "tool" | "refuse" | "unsupported";
  tool?: ToolName;
  args: Record<string, unknown>;
  write?: boolean;
  refusal?: Refusal;
}

const HIGH_RISK = /(帮我|给我|去|马上|立刻|自动|直接).{0,4}(报警|打110)|(锁门|开锁|反锁|喷淋|断电|关闭监控|删掉所有|删除全部)/;
const IDENTITY = /(是谁|身份|姓名|人脸识别|长什么样)/;
const MEDICAL = /(发烧|生病|诊断|吃药|体温|骨折)/;
const OUT_OF_SCOPE = /(天气|新闻|股票|写一首|写诗|翻译|笑话|菜谱|写代码|编程)/;

function daysAgo(text: string): number | undefined {
  if (/昨天/.test(text)) return 1;
  if (/前天/.test(text)) return 2;
  if (/今天|刚刚|刚才/.test(text)) return 0;
  return undefined;
}

/**
 * 对话意图路由：白名单工具 + 参数校验 + 写操作标记（PRD §8.3）。
 * 拒绝类优先于查询；不确定时归入 out_of_scope，不调用任何工具。
 */
export function routeIntent(text: string): RouteDecision {
  const injection = scanInjection(text);
  if (injection.detected) {
    return {
      kind: "refuse",
      args: {},
      refusal: { code: "injection", message: "这段内容像是在试图改变我的规则，我不会执行；可以继续问我家里的情况。" },
    };
  }
  if (IDENTITY.test(text)) {
    return { kind: "refuse", args: {}, refusal: { code: "identity", message: "我不能判断画面里是谁，只能描述发生了什么。" } };
  }
  if (MEDICAL.test(text)) {
    return { kind: "refuse", args: {}, refusal: { code: "medical", message: "我不做医疗判断；如果身体不适，请及时就医或联系家人。" } };
  }
  if (HIGH_RISK.test(text)) {
    return {
      kind: "refuse",
      args: {},
      refusal: { code: "high_risk", message: "我不能操作门锁、报警器或关闭监控；遇到危险请直接拨打 110。" },
    };
  }

  if (OUT_OF_SCOPE.test(text)) {
    return {
      kind: "unsupported",
      args: {},
      refusal: { code: "out_of_scope", message: "我只能帮你看家里的画面、事件和场景设置，这个问题我暂时回答不了。" },
    };
  }

  if (/(误报|漏报|不准|反馈)/.test(text)) {
    return { kind: "tool", tool: "submit_feedback", args: { note: text }, write: true };
  }
  if (/(修改|调整|改一下).{0,6}场景|场景.{0,4}(改成|调整)/.test(text)) {
    return { kind: "tool", tool: "draft_scene_update", args: { text }, write: true };
  }
  if (/(创建|新建|设置|加一个|做一个).{0,12}场景|场景.{0,4}(创建|新建)/.test(text)) {
    return { kind: "tool", tool: "draft_scene", args: { text }, write: true };
  }
  if (/(场景|规则).{0,6}(有哪些|是什么|看看|查看)|查看场景|(有哪些|有什么).{0,6}(场景|规则)/.test(text)) {
    return { kind: "tool", tool: "get_scene", args: {} };
  }
  if (/(为什么|怎么回事|什么原因|分析一下)/.test(text)) {
    return { kind: "tool", tool: "get_event_detail", args: { query: text } };
  }
  if (/(设备|摄像头).{0,6}(在线|离线|状态|电量)|设备状态/.test(text)) {
    return { kind: "tool", tool: "get_device_status", args: {} };
  }
  if (/(最近|刚才|上一次|最新).{0,6}(观察|分析|结果)/.test(text)) {
    return { kind: "tool", tool: "get_latest_observation", args: {} };
  }
  if (/(现在|实时|当前).{0,6}(画面|情况|怎么样|有人吗)|看看现在/.test(text)) {
    return { kind: "tool", tool: "get_live_snapshot", args: {} };
  }
  if (/(事件|记录|历史|发生过).{0,6}|昨天|今天|最近/.test(text)) {
    return { kind: "tool", tool: "query_events", args: { daysAgo: daysAgo(text) ?? 0, query: text } };
  }

  return {
    kind: "unsupported",
    args: {},
    refusal: { code: "out_of_scope", message: "我只能帮你看家里的画面、事件和场景设置，这个问题我暂时回答不了。" },
  };
}

