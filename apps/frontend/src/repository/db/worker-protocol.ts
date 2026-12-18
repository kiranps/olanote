export type DatabaseRequest = {
  id: number;
  model: string;
  action: string;
  payload?: unknown;
};

export type DatabaseResponse =
  | { id: number; type: "result"; result: unknown }
  | { id: number; type: "event"; event: string; payload?: unknown }
  | { id: number; type: "error"; message: string };
