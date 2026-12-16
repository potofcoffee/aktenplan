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
export interface MetadataDocumentType {
  readonly name: string;
  readonly synonyms: readonly string[];
}

export interface MetadataTag {
  readonly name: string;
  readonly rule: string;
}

export interface MetadataSnapshot {
  readonly documentTypes: readonly MetadataDocumentType[];
  readonly fallbackType: string;
  readonly ambiguityHint: string;
  readonly tags: readonly MetadataTag[];
  readonly personTagSource: string;
  readonly personTagsMultiple: boolean;
  readonly personTagsAffectedOnly: boolean;
  readonly familyPersonTag: string;
  readonly aclAllowed: readonly string[];
  readonly aclFreigabeTag: string;
  readonly aclRules: Readonly<Record<string, string>>;
  readonly manualOrSystemTags: readonly string[];
  /** Synonym, das auf mehrere kanonische Typen passt – kontextabhängig zu behandeln. */
  readonly ambiguousSynonyms: ReadonlyMap<string, readonly string[]>;
}

export interface PlanSnapshot {
  readonly nodes: readonly PlanNode[];
  readonly byCode: ReadonlyMap<string, PlanNode>;
  readonly children: ReadonlyMap<string, readonly PlanNode[]>;
  readonly keywords: ReadonlyMap<string, readonly string[]>;
  readonly keywordLabels: ReadonlyMap<string, string>;
  readonly metadata: MetadataSnapshot;
  readonly commit: string;
  readonly activatedAt: string;
  readonly sourceFiles: readonly SourceYamlFile[];
}

export interface SourceYamlFile {
  readonly path: string;
  readonly document: Readonly<Record<string, unknown>>;
}
