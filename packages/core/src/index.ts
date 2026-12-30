// Public entry point of @ao/core: re-exports the platform-neutral domain model and helpers.
export const packageName = "@ao/core";

export { isId, newId, shortId } from "./ids.js";
export { blank, nonBlank } from "./blank.js";

export * from "./model/index.js";

export {
  HIGHLIGHT_COLOURS,
  HIGHLIGHT_COLOUR_LABELS,
  ZOTERO_REFERENCE_COLOURS,
  highlightColourOf,
  nearestHighlightColour,
} from "./annotations/highlightColours.js";
export type { HighlightColourName } from "./annotations/highlightColours.js";
export { EPUB_SORT_INDEX_PATTERN, SORT_INDEX_PATTERN, pdfSortIndex, sortAnnotations } from "./annotations/sortIndex.js";
export { cjkBigrams, cjkRuns, hasCjk, latinWords } from "./annotations/words.js";
export { matchAnnotations } from "./annotations/match.js";

export {
  datedFileName,
  defaultTemplates,
  derivedFileName,
  encName,
  formatModified,
  originalFileName,
  pseudonymize,
  sanitizeSegment,
  sourceFolderName,
  withCollisionSuffix,
} from "./naming.js";
export type { NamingTemplates } from "./naming.js";
export { dayIn, eventDay, eventDayForFolderName, eventInstant, eventStamp } from "./dates.js";
export { creatorNameTexts, identityKey, likelyPairs, mapKeys, nameForms } from "./participant-names.js";
export type { CreatorName, NameForm } from "./participant-names.js";

export { GENESIS_HASH, sealEvent, verifyChain } from "./audit.js";
export type { AuditEvent, AuditBreakReason, AuditVerifyResult } from "./audit.js";

export { RICH_TEXT_FIELDS, diffToChanges, mergeConcurrent } from "./changelog.js";
export type { Change, ChangeMeta, EntityType, MergeConflict } from "./changelog.js";

export type { AcquireMethod } from "./governance/schema.js";
export {
  ACQUIRE_METHODS,
  CAPTURE_METHODS,
  DEFAULT_GOVERNANCE,
  GovernanceParseError,
  PROCESSING_OPS,
  PROFILES,
  PUBLIC_METADATA_SERVICES,
  RESIDENCY_KINDS,
  parseGovernance,
  parseGovernanceWithWarnings,
} from "./governance/schema.js";
export type {
  GovernanceConfig,
  GovernanceException,
  GovernanceWarning,
  PartialGovernance,
  ProcessingOp,
  Profile,
  ResidencyKind,
  Vendor,
} from "./governance/schema.js";
export { PROFILE_MINIMUMS, PROFILE_RULES } from "./governance/profiles/index.js";
export type { ProfileRules } from "./governance/profiles/index.js";
export { applyMinimum, effectivePolicy, loosenedControls } from "./governance/merge.js";
export type { EffectivePolicy, Violation } from "./governance/merge.js";

export { LOCATION_NEEDS_ENCRYPTION, LOCATION_NEEDS_ENCRYPTION_UNREAD, LOCATION_REFUSAL, LOCATION_UNREAD_REFUSAL, evaluate, instagramPictureCommentsAllowed } from "./governance/engine.js";
export type { Condition, PolicyAction, PolicyDecision, PolicyRequest } from "./governance/engine.js";

export { DOC_TEXT_LIMIT, NO_SPACE_SCRIPT, TITLE_AGREE, groundedIn, normalizeTitle, sameLetters, titleNumbers, titleSimilarity, titlesAgree } from "./verify/evidence.js";
export type { LookupEvidence } from "./verify/evidence.js";
export { REQUIRED_FIELDS, ZOTERO_CONFLICT_CHECK, applyVerification, currentClaims, recheckSourceFile, verifyDraft } from "./verify/recheck.js";
export { sourceName as evidenceSourceName } from "./verify/checks.js";
export type { VerificationReport, VerifyContext } from "./verify/recheck.js";

export * from "./import/index.js";

export * from "./citation/index.js";

// The address classifier and the browser-session acknowledgement: one definition for the library and the interface (R146).
export { HELD_SECRET_NOTE, MAX_ADDRESS_LENGTH, addressHeldSecret, classifyUrl, cleanAddress, isCollectionLink, isPostLink, isWebAddress, leadsToOnePost } from "./capture/platforms.js";
export type { ClassifiedUrl, LinkKind, Platform } from "./capture/platforms.js";
export { COOKIES_ACKNOWLEDGEMENT } from "./capture/acknowledgement.js";
export { KEY_PREFIXES, ORDINARY_WORDS, SECRET_WORDS, SIGNED_LINK_NAMES, TOKEN_PREFIXES, nameClass, nameWords, secretName } from "./capture/secret-names.js";
export { ASPNET_KEY, HEX_KEY, MIXED_KEY, keyLikeValue, sessionLike, signedTokenValue } from "./capture/key-shape.js";
