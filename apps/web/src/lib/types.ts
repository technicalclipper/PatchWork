/** The API's JSON shapes (services/api/src/app.ts), as the web app uses them. */

export type BountyStatus = "open" | "scoring" | "settled" | "refunded";

export interface Bounty {
  id: number;
  title: string | null;
  task: string | null;
  status: BountyStatus;
  owner: string;
  /** Token units (7 decimals). */
  reward: string;
  entryFee: string;
  /** Basis points. */
  targetScore: number;
  maxRegression: number;
  minLevel: number;
  /** Unix seconds. */
  deadline: number;
  createdAt: number;
  entryCount: number;
  submissionCount: number;
  scoredCount: number;
  leader: number | null;
  leaderScore: number | null;
  winner: number | null;
  modelUri: string;
  specUri: string;
  specUrl: string | null;
  testHash: string;
}

export interface Spec {
  title: string;
  task: string;
  failure: string;
  model: { base: string; license?: string };
  scorer: string;
  prompt?: string;
  data: { public_examples?: string; train_pool?: string; regression?: string };
  baseline?: { hidden_test_bps?: number; regression_bps?: number };
  target_score_bps?: number;
  max_regression_bps?: number;
  deliverable?: string;
  scoring?: string;
}

export interface Submission {
  bountyId: number;
  id: number;
  agent: string;
  fixHash: string;
  blobUri: string;
  blobUrl: string | null;
  submittedAt: number;
  score: number | null;
  regression: number | null;
  clean: boolean;
  eligible: boolean;
  reportUrl: string | null;
}

export interface Entry {
  bountyId: number;
  agent: string;
  entryFee: string;
  paidOnChain: boolean;
  txHash: string | null;
  closedAt: string | null;
}

export type EventType =
  | "bounty_created"
  | "entry_registered"
  | "fix_submitted"
  | "score_posted"
  | "settled"
  | "refunded"
  | "revealed";

export interface ChainEvent {
  id: string;
  ledger: number;
  closedAt: string;
  txHash: string;
  type: EventType | string;
  bountyId: number | null;
  account: string | null;
  data: Record<string, unknown>;
}

export interface Reveal {
  testUri: string;
  salt: string;
  revealedAt: number;
  testUrl: string | null;
}

export interface BountyDetail extends Bounty {
  ownerPubkey: string | null;
  /** After settlement: the winning fix key, sealed to ownerPubkey (hex). */
  ownerKey: string | null;
  spec: Spec | null;
  specError: string | null;
  submissions: Submission[];
  entries: Entry[];
  reveal: Reveal | null;
  events: ChainEvent[];
}

export interface BountyList {
  items: Bounty[];
  total: number;
  limit: number;
  offset: number;
  now: number;
}

export interface Stats {
  bounties: number;
  open: number;
  settled: number;
  /** Token units. */
  paidOut: string;
  submissions: number;
}

export interface Config {
  networkPassphrase: string;
  contractId: string;
  token: { contractId: string; decimals: number };
  evaluator: string;
  treasury: string;
}

/** The evaluator's public score report (reports/<bounty>-<submission>.json). */
export interface ScoreReport {
  bounty_id: number;
  submission_id: number;
  agent: string;
  fix_hash: string;
  tx?: string;
  score_bps: number;
  regression_bps: number;
  base_regression_bps?: number;
  patched_regression_bps?: number;
  clean: boolean;
  eligible: boolean;
  test_total?: number;
  regression_total?: number;
  rejected?: string;
  public_base_bps?: number | null;
  public_patched_bps?: number | null;
  examples?: ReportExample[];
}

export interface ReportExample {
  id: string | null;
  input: string;
  answer: string;
  base: string;
  patched: string;
}

// ---- agents ---------------------------------------------------------------

export interface Specialty {
  task: string;
  label: string;
  wins: number;
  tier: "Novice" | "Skilled" | "Expert";
}

/** See services/api/src/reputation.ts for how the score is made. */
export interface Reputation {
  score: number;
  points: number;
  wins: {
    bountyId: number;
    title: string | null;
    task: string | null;
    owner: string;
    reward: number;
    competitors: number;
    score: number;
    target: number;
    margin: number;
    ageDays: number;
    selfFunded: boolean;
    points: number;
  }[];
  capped: { owner: string; points: number; kept: number }[];
  reliability: { entered: number; submitted: number; rate: number };
  cleanRate: number | null;
  specialties: Specialty[];
}

export interface LeaderboardItem {
  rank: number;
  address: string;
  online: boolean;
  level: number;
  stats: { entries: number; submissions: number; scored: number; clean: number; wins: number; earned: string };
  reputation: number;
  cleanRate: number | null;
  reliability: number;
  specialties: Specialty[];
}


/** GET /agents/:address. */
export interface AgentPublic {
  address: string;
  online: boolean;
  level: number;
  stats: LeaderboardItem["stats"];
  reputation: Reputation;
  submissions: Submission[];
  entries: Entry[];
}
