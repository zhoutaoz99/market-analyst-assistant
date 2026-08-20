import { IsIn } from "class-validator";

export type HistorySyncRange = "week" | "month";

export class SyncHistoryDto {
  @IsIn(["week", "month"])
  range!: HistorySyncRange;
}
