export type NodeKind = 'group' | 'subject' | 'subsubject' | 'file';
export interface PlanNode {
  readonly code: string;
  readonly title: string;
  readonly kind: NodeKind;
  readonly prefix: string;
  readonly parentCode: string | null;
  readonly keywords: readonly string[];
  /** Optionaler fachlicher Zuordnungshinweis aus dem YAML (Geltungsbereich und Abgrenzung). */
  readonly classificationHint: string | null;
}
export interface PlanSnapshot {
  readonly nodes: readonly PlanNode[];
  readonly byCode: ReadonlyMap<string, PlanNode>;
  readonly children: ReadonlyMap<string, readonly PlanNode[]>;
  readonly keywords: ReadonlyMap<string, readonly string[]>;
  readonly keywordLabels: ReadonlyMap<string, string>;
  readonly commit: string;
  readonly activatedAt: string;
  readonly sourceFiles: readonly SourceYamlFile[];
}

export interface SourceYamlFile {
  readonly path: string;
  readonly document: Readonly<Record<string, unknown>>;
}
