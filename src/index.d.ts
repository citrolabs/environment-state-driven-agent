/// <reference types="node" />

export interface ModelFrame {
  id: number;
  width: number;
  height: number;
  webp: Buffer;
  pointer?: [number, number];
}
/** A snapshot that the environment adapter supplies for a decision. */
export interface Observation {
  text?: string;
  frames?: ModelFrame[];
}
export interface Turn {
  text: string;
  frames: ModelFrame[];
  reply: string;
}
export interface Action {
  op: string;
  args?: (string | number)[];
}
export interface Usage {
  total: number;
  input?: number;
  output?: number;
  cached?: number;
  costNanoCny?: number;
}
export interface Proposal {
  text: string;
  truncated?: boolean;
  usage?: Usage;
}
export interface ModelInput {
  goal: string;
  instructions: string;
  history: readonly Turn[];
  frames: ModelFrame[];
  text: string;
  signal: AbortSignal;
  network: Record<string, number>;
}
export type Effort = 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export interface Model {
  readonly effort?: Effort;
  readonly timeoutMs?: number;
  (input: ModelInput): Promise<Proposal>;
  route?: string;
  prefetch?(frame: ModelFrame, signal: AbortSignal): Promise<unknown>;
  close?(): Promise<unknown>;
}
interface ModelSettings {
  model?: string;
  effort?: 'auto' | Effort;
  timeoutMs?: number;
}
interface ModelOptions extends ModelSettings {
  apiKey: string;
  fetch?: typeof fetch;
}
export function codex(
  options?: ModelSettings & { model?: 'gpt-6.3-astra' | 'gpt-6.1-terra' },
): Model & { check(): Promise<void> };
export function openai(options: ModelOptions & { api?: 'responses' | 'chat'; baseURL?: string }): Model;
export function deepseek(
  options: ModelOptions & { files?: boolean; effort?: 'auto' | 'none' | 'low' | 'high' | 'max' },
): Model;
export class InvalidPlan extends Error {}
export const limits: Readonly<{ requests: number; inputs: number; durationMs: number }>;
interface Context {
  signal: AbortSignal;
  round: number;
  request: string;
}
export interface Receipt<O extends Observation> {
  status: string;
  steps: string[];
  observation?: O;
  message?: string;
  notice?: string;
  failedCheck?: boolean;
}
export interface Environment<O extends Observation = Observation, A extends Action = Action> {
  instructions: string;
  /** The core calls this method for the initial state or when a fresh snapshot is needed. */
  observe(context: Context & { start?: boolean; resume?: boolean; correction?: boolean }): Promise<O>;
  /** Signal a state change during inference without waiting for a model action. */
  watch?(
    context: Context & { observation: O; ended: AbortSignal; invalidate(): void },
  ): Promise<{ status: string; observation?: O }>;
  parse(text: string, observation: O, options: { single: boolean }): A[];
  isInput?(action: A): boolean;
  plannedInputs?(plan: A[]): number;
  execute(
    plan: A[],
    observation: O,
    context: Context & { prefetch?: Model['prefetch']; interrupt: AbortSignal },
  ): Promise<Receipt<O>>;
  finish?(context: Context): Promise<O | void>;
  pause?(context: Context): Promise<unknown>;
}
export interface AgentEvent {
  op: string;
  /** Cumulative session totals on the stop event, including interrupted runs. */
  requests?: number;
  inputs?: number;
  tokens?: AgentResult['tokens'];
  round?: number;
  id?: string;
  elapsed?: number;
  status?: string;
  steps?: string[];
  ms?: number;
  usage?: Usage;
  network?: Record<string, number>;
  replay?: string;
  listening?: boolean;
  replaced?: boolean;
  count?: number;
}
export interface AgentResult {
  status: 'done' | 'paused';
  message: string;
  requests: number;
  inputs: number;
  elapsed: number;
  tokens: Partial<Usage> & { reported: number; cacheInput?: number; priced?: number };
}
/** Only pass final, trusted user instructions to this handle. */
export interface LiveControl {
  /** Returns false when the task no longer accepts updates or text is empty. */
  send(text: string, options?: { replace?: boolean }): boolean;
}
export function sendMessage(
  id: string,
  text: string,
  options?: { directory?: string; replace?: boolean },
): Promise<void>;
interface RunOptions {
  onReady?(control: LiveControl): void;
  model: Model;
  rounds?: number;
  signal?: AbortSignal;
  onEvent?: (event: AgentEvent) => void;
}
export function runAgent<O extends Observation, A extends Action>(
  options: RunOptions & { goal: string; environment: Environment<O, A> },
): Promise<AgentResult>;

export interface NativeFrame {
  id: number;
  width: number;
  height: number;
  png: Buffer;
  pointer?: [number, number];
  nav?: number;
}
export interface BrowserObservation extends Observation {
  frames: ModelFrame[];
  anchor: NativeFrame;
  /** Consecutive unchanged idle turns before this decision. */
  idleStreak?: number;
}
export interface BrowserAction extends Action {
  args: (number | string)[];
}
export interface DriverResult {
  status: string;
  frames?: NativeFrame[];
  steps?: string[];
  pointer?: [number, number];
  checks?: Array<{ reason?: string }>;
  changed?: boolean;
  message?: string;
  sequence?: number;
}
export interface DriverContext extends Context {
  /** Stop before the next input and return receipts for work already sent. */
  interrupt?: AbortSignal;
  /** Refresh after rejection of a proposal that dispatched no input. */
  correction?: boolean;
  anchor?: NativeFrame;
  plan?: BrowserAction[];
  pointer?: [number, number];
  /** Consecutive unchanged idle turns before this decision. */
  idleStreak?: number;
  keep?: boolean;
  name?: string;
  url?: string;
  onCheckpoint?: (frame: NativeFrame) => void;
}
type Operation = 'start' | 'resume' | 'observe' | 'execute' | 'finish' | 'pause';
type WatchContext = DriverContext & { ended: AbortSignal; invalidate(): void };
export interface BrowserDriver {
  call(op: Operation, context: DriverContext): Promise<DriverResult>;
  watch?(context: WatchContext): Promise<DriverResult>;
}
export interface DriverConfig {
  journal: string;
  binding?: { name: string; spaceId: number; sequence: number };
  replay?: string;
  motion?: boolean;
}
export class EgoDriver implements BrowserDriver {
  constructor(config: DriverConfig);
  call(op: Operation, context: DriverContext): Promise<DriverResult>;
  watch(context: WatchContext): Promise<DriverResult>;
}
interface BrowserSettings {
  url?: string;
  /** Enable the browser adapter’s watcher during inference. Preflight checks run either way. */
  monitor?: boolean;
  keep?: boolean;
  single?: boolean;
}
export function browserEnvironment(
  driver: BrowserDriver,
  options?: BrowserSettings,
): Environment<BrowserObservation, BrowserAction>;
export function parseActions(
  text: string,
  viewport: { width: number; height: number },
  limit?: number,
): BrowserAction[];
export type BrowserOptions = RunOptions &
  BrowserSettings & {
    browser?: 'ego';
    motion?: boolean;
    directory?: string;
    replay?: boolean;
    /** Enable same-user local IPC on supported Unix systems. */
    listen?: boolean;
    verified?: boolean;
    driver?: (config: DriverConfig) => BrowserDriver;
  } & ({ goal: string; resume?: never } | { resume: string; goal?: string });
export function runBrowser(options: BrowserOptions): Promise<AgentResult & { id: string; replay?: string }>;
