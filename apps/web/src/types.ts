export type User = {
  id: string;
  email: string;
  displayName: string;
};

export type Tag = {
  id: string;
  name: string;
  itemCount?: number;
};

export type Collection = {
  id: string;
  name: string;
  description: string;
  itemCount?: number;
};

export type Item = {
  id: string;
  title: string;
  body: string;
  type: 'note' | 'link' | 'clip' | 'image' | 'file' | string;
  contentFormat?: 'plain' | 'markdown' | 'code' | string;
  sourceUrl?: string | null;
  sourceDomain?: string | null;
  privacyClass?: 'standard' | 'sensitive' | 'local_only';
  status: 'inbox' | 'archived' | 'deleted';
  isFavorite: boolean;
  indexStatus?: string;
  indexError?: string | null;
  aiSummary?: string | null;
  topics?: string[];
  sourceTitle?: string | null;
  sourceAuthor?: string | null;
  sourceSnapshotVersion?: number;
  readerStatus?: 'unread' | 'reading' | 'read' | 'snoozed';
  readProgress?: number;
  remindAt?: string | null;
  readerSettings?: { fontSize?: number; dark?: boolean; lineHeight?: number; serif?: boolean };
  linkStatus?: string;
  createdAt: string;
  updatedAt: string;
  snippet?: string;
  tags?: Tag[];
  collections?: Collection[];
};

export type Citation = {
  id: string;
  itemId: string;
  title: string;
  excerpt: string;
  sourceUrl?: string | null;
  locator?: { position?: number };
};

export type Message = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  citations?: Citation[];
  processingMetadata?: {
    channel?: string;
    localReason?: string | null;
    provider?: string;
    model?: string | null;
    embeddingModel?: string;
    embeddingVersion?: string;
    scope?: string;
    retrievedCount?: number;
    policyAllowedCount?: number;
    excludedCount?: number;
  };
};

export type ConversationSummary = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
};

export type Revision = {
  id: string;
  revisionNumber: number;
  title: string;
  body: string;
  createdAt: string;
};

export type Highlight = {
  id: string;
  quote: string;
  locator?: Record<string, unknown>;
};

export type Attachment = {
  id: string;
  fileName: string;
  contentType: string;
  byteSize: number;
};

export type ItemDetails = {
  item: Item;
  revisions: Revision[];
  attachments: Attachment[];
  highlights: Highlight[];
  actionItems?: Array<{ id: string; text: string; status: string }>;
  entities?: Array<{ id: string; name: string; entityType: string }>;
};

export type RelatedGroup = {
  id: string;
  title: string;
  body: string;
  type: string;
  sourceUrl?: string | null;
  relationType?: string;
  score?: number;
};

export type RelatedData = {
  similar: RelatedGroup[];
  related: RelatedGroup[];
  duplicates: RelatedGroup[];
  backlinks: RelatedGroup[];
  outgoing: RelatedGroup[];
};

export type OrganizationSuggestion = {
  id: string;
  baseRevision: number;
  modelVersion: string;
  status: string;
  payload: {
    summary?: string;
    tags?: string[];
    topics?: string[];
    entities?: Array<{ name: string; entityType?: string }>;
    actionItems?: string[];
  };
};

export type SmartView = {
  id: string;
  name: string;
  description: string;
  query: Record<string, string>;
  itemCount?: number;
};

export type PrivacyPolicy = {
  cloudAllowed: boolean;
  localFirst: boolean;
  cloudContentScope: 'all' | 'standard_only';
  defaultPrivacyClass: 'standard' | 'sensitive' | 'local_only';
};

export type ProviderSetting = {
  provider: string;
  baseUrl?: string | null;
  model?: string | null;
  isDefault: boolean;
  hasApiKey?: boolean;
  updatedAt?: string;
};

export type PublicShareState = {
  enabled: boolean;
  share: {
    id: string;
    tokenPrefix?: string;
    shareUrl?: string;
    createdAt: string;
    expiresAt?: string | null;
  } | null;
};

export type View =
  | 'inbox'
  | 'all'
  | 'favorites'
  | 'archived'
  | 'reader'
  | 'collections'
  | 'tags'
  | 'smartViews'
  | 'discover'
  | 'review'
  | 'evaluations'
  | 'templates'
  | 'search'
  | 'ai'
  | 'memories'
  | 'settings';

export type ThemeMode = 'light' | 'dark' | 'system';

export type Requester = (path: string, options?: RequestInit) => Promise<any>;
