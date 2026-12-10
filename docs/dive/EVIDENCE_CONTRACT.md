# Evidence contract: `approved-comps.v1`

The private institutional evidence registry remains the
institutional master record. It is never read by the engine, never copied into
this repository and never linked from public code. The engine reads only
**approved evidence packages**: public JSON exports that follow this contract
and pass `validatePackage()` in `js/dive/evidence.js`.

## Flow

```
Private registry ─► intake ─► verification ─► licensing ─► eligibility decision
                                                            │
                     approved export (this contract) ◄──────┘  (reviewed, versioned)
                                │
               pull request to data/dive/evidence/ ─► CI validation ─► GM merge ─► Pages
```

1. **Raw intake, verification and licensing** happen privately.
2. **Eligibility** is decided per record: `display_eligible` (may be shown with
   its citation) and `calibration_eligible` (may influence a price).
3. **Export**: only approved records and only the fields below; no private
   notes, Drive identifiers, contacts, negotiation data or internal valuations.
4. **Import**: the package is committed by pull request. CI rejects schema
   errors, synthetic packages, private document links and eligibility claims
   that the evidence does not support. General Management merges.

## Package fields

| Field | Required | Meaning |
|---|---|---|
| `schema` | yes | `"approved-comps.v1"` |
| `package_id`, `export_version` | yes | stable identity and semantic version of the export |
| `registry_as_of` | yes | date of the registry state exported |
| `purpose` | yes | e.g. `reference_context_only`, `calibration` |
| `synthetic` | yes | must be `false` in production; synthetic packages are rejected |
| `currency_base` | yes | `"USD"` |
| `fx` | yes | `{ method, source, rates: { CUR: { YEAR: rate } } }`; a record without a rate is not converted and not used |
| `content_sha256` | recommended | hash of `records` for traceability |
| `records` | yes | array of transaction records |

## Record fields

| Field | Required | Rule |
|---|---|---|
| `tx_id` | yes | stable, `PREFIX-TX-NNNN` or the registry form `TX-SOURCE-PART[-PART…]` (revision 1.4); never reused |
| `domain` | yes | lower-case ASCII; IDN in Punycode |
| `sale_price` | yes | positive number, or `null` if undisclosed |
| `currency` | yes | ISO 4217 |
| `price_precision` | no | `exact`, `rounded`, `approximate`, `undisclosed` |
| `sale_date` | yes | `YYYY`, `YYYY-MM` or `YYYY-MM-DD`; precision is preserved |
| `marketplace`, `venue_class` | yes / no | venue; class in `auction`, `marketplace`, `broker`, `private`, `corporate`, `bankruptcy`, `unknown` |
| `market_side` | no | `wholesale`, `retail`, `unknown` |
| `source_reference` | yes | `{ title, url }`; https only; no private document links |
| `transaction_scope` | yes | `domain_only`, `bundle`, `domain_plus_assets`, `business`, `unknown` |
| `evidence_status` | yes | `VERIFIED`, `REPORTED`, `DISPUTED`, `UNVERIFIED` |
| `license_basis` | yes | `public_fact_citation`, `public_record`, `licensed`, `written_permission`, `restricted`, `not_established` |
| `display_eligible` | yes | requires a citation or display right |
| `calibration_eligible` | yes | requires `VERIFIED` and `licensed`, `written_permission` or `public_record`, plus the observation metadata below |
| `resale_of`, `correction_of` | no | link to earlier `tx_id` |
| `notes_public` | no | short public note only |

### Observation metadata (contract revision 1.1)

These fields are optional for display-only records and enforced whenever
present. A record may be `calibration_eligible` only when `amount_basis`,
`date_kind` and `evidence_class` are present and describe a completed,
domain-only sale at a buyer price with a known closing date.

| Field | Rule |
|---|---|
| `amount_decimal` | the amount exactly as stated, as a decimal string; must equal `sale_price` |
| `amount_basis` | `gross_venue_display`, `net_cash_proceeds`, `total_consideration`, `lease_to_own_total`, `conditional`, `noncash`, `quoted_conversion`, `unknown`. Only `gross_venue_display` and `total_consideration` can calibrate |
| `price_derivation` | `stated`, `allocated_from_bundle`, `bid`, `benchmark`, `aggregate`. Anything other than `stated` must carry `sale_price: null` |
| `source_reported_usd` | a USD figure published by the source; kept separately and never used as the converted price |
| `date_kind` | `closing_date`, `agreement_date`, `announcement_date`, `publication_date`, `report_window`, `unknown`. A report window stays a window and never becomes a sale date or bound without supporting evidence. `sale_date` stays `null` unless the date is a closing date; other dates go in `reported_date` |
| `sale_date_precision` | `day`, `month`, `year`, `upper_bound`, `unknown`; must match `sale_date`. An upper bound goes in `sale_date_upper_bound` with `sale_date: null`. No day is ever inferred from a range, month or publication date |
| `evidence_class` | `closed_spot_domain_only`, `venue_reported`, `credible_secondary`, `unconfirmed`, `conflict`, `offer_or_bid`, `lease_to_own`, `registry_first_sale`, `bundle_or_business`, `noncash_or_mixed`. Only the first two can calibrate; `offer_or_bid`, `unconfirmed` and `conflict` are never displayed as a sale. The class is independent of the usage permission in `license_basis` |
| `domain_unicode` | display form of an IDN; must round-trip (NFC, IDNA) to `domain` |
| `domain_original`, `psl_version` | the source's original spelling and the Public Suffix List version used; stored, never used to rewrite identity |
| `lineage` | upstream origin of the report. Reports sharing a lineage are one observation, not independent corroboration |

### Classification axes (contract revision 1.2)

Optional, enforced when present. Each axis is judged on its own; none is
derived from another, and a strong value on one never lifts another.

| Field | Rule |
|---|---|
| `evidence_quality` | `primary_source_verified`, `independently_corroborated`, `credibly_reported`, `partially_documented`, `unverified`, `conflicting`, `rejected`. Only the first two can calibrate; `unverified`, `conflicting` and `rejected` are never displayed as a sale. `independently_corroborated` needs a `lineage` and at least one different entry in `corroborating_lineages` |
| `evidence_tags` | any of `party_reported`, `party_corroborated`, `venue_reported`, `explicit_completion`. Statements by the two parties or intermediaries of one deal are `party_corroborated`, which is not independent corroboration |
| `transaction_type` | `domain_only_settled`, `ask_bid_or_pending`, `lease_to_own`, `bundle_or_business`, `registry_premium_trustee_or_dispute`. Only the first can calibrate. An ask, bid or pending deal has no sale price; a lease-to-own total is not a cash close; registry premium, trustee and dispute channels are never pooled with secondary sales |
| `permissions` | `{ fact_recording, descriptive_analysis, automated_ingestion, calibration, public_display }`, each `true` or `false` and checked independently. `display_eligible` needs `public_display`; `calibration_eligible` needs `calibration`; market statistics need `descriptive_analysis` as well as display. Records without this object keep the revision 1.0 rules |
| `classification` | independent axes `lexical`, `semantic`, `industry`, `industry_basis` (`known` or `possible`), `commercial_function`, `structure`, `language`, `extension_fit`, `market_context`. Buyer sector is never inferred from the name. One `primary_category` is derived when the package is read and is never written back |

No string field may begin with `=`, `+`, `@`, a tab or a carriage return
(spreadsheet formula guard). A package may state `record_count`, which must
match. Aggregate statistics are never records in this package.

### Repeat sales and purpose-specific use (contract revision 1.3)

| Field | Rule |
|---|---|
| `resale_of` | the `tx_id` of the earlier sale of the same domain. It links two distinct transaction identities; it must point to a record in the package, of the same domain, not to itself, not dated after this sale, and not in a cycle. Only a link establishes a repeat sale: the same name at two dates without a link is a possible resale and is never compared |
| `contract_revision` (package) | `"1.3"` or later: every record must carry `permissions`; a missing object is an error, never an assumption (fail closed). Packages without it keep the earlier rules |
| `sale_date_precision` | adds `window` (`sale_date_window_start`, `sale_date_window_end`), `lower_bound` (`sale_date_lower_bound`) and `conflict`. None of these, nor `unknown`, may carry a `sale_date`; no closing day is inferred from a window, bound or publication date |
| `permissions.private_validation` | optional sixth permission, `true` or `false`; absent means not granted. It allows use as a private validation holdout in an offline run and never opens ingestion into the public engine, calibration or display |

### Detailed transaction mechanism (contract revision 1.4)

| Field | Rule |
|---|---|
| `transaction_mechanism` | optional: `auction`, `fixed_price`, `negotiated_offer`, `brokered_private`, `direct_private`, `corporate_acquisition`, `court_or_insolvency`, `other`, `unknown`. It records how a sale was made and is separate from the general `transaction_type` classification: two settled domain-only sales can still be an auction and a direct sale |

Two linked sales are compared (direction, nominal change and ratio) only when
both have the same established detailed mechanism. If the mechanisms differ, or
either is missing, `other` or `unknown`, the step is indeterminate: no ratio and
no direction. A mechanism is never inferred from the venue or the general
classification.

Each purpose is decided on its own permission:

| Use | Requires |
|---|---|
| Any use in the public engine | `automated_ingestion` |
| Public display of a sale | `public_display`, a display right and a converted price |
| Sales history (original currency) | `descriptive_analysis`; in the public engine also the display right |
| Market statistics | `descriptive_analysis` and a converted price; in the public engine also the display right |
| Private validation holdout | the private context and `private_validation`; not `calibration` |
| Financial calibration | `calibration`, `calibration_eligible` and the calibration evidence rules |

The private context exists only for offline runs on private packages outside
the public repository. A private package is never committed or deployed.

A browser-delivered (production) package is public in full: it may hold only
records with display eligibility and, where `permissions` are stated, with
`public_display` and `automated_ingestion`. A restricted record is never
shipped and hidden by the page. In the public engine, a record without a
display right is not considered, listed, named or counted anywhere: not in
comparables, in related-but-excluded sales, in a domain's own sales history
or in a repeat-sale chain. A restricted episode inside a chain is omitted
and no comparison is made across it.

An explicit `resale_of` link does not override an unresolved identity: when
the two records' possible dates overlap or lie within two months, the link is
accepted only if they come from different lineages and different sources;
otherwise both are flagged as an unresolved possible duplicate and neither is
described or used. A link through a duplicate, superseded or conflicting
record yields no comparison.

## Engine-side normalisation

- Currency converted only with the package's own rates and only when the
  package states the rate source and convention (`fx.source`, `fx.method`);
  results are rounded to whole USD and the method is shown per record.
  Otherwise the converted price stays `null`.
- Duplicates (same domain, ≤ 2 months, same price, whatever the venue, so a
  republication is not a second sale) and superseded corrections are blocked;
  conflicting prices on the same basis within 2 months are blocked on both
  sides, unless one record declares the other as `resale_of`, which settles the
  relation even within the window and at an equal price. Later sales of the
  same name without a link are flagged as possible resales, not compared.
- Recorded amounts, currencies, dates, date precision and mechanisms are
  never changed by the engine. Linked repeat sales are reported step by step
  in the original currency. A step is compared only when both sales share the
  currency, transaction type and amount basis, are domain-only and disclose
  their amounts; otherwise it is indeterminate and has no ratio or direction.
  Directions are higher, lower, unchanged (equal exact amounts) or
  approximately unchanged (equal amounts, at least one rounded or
  approximate). No conversion, inflation adjustment, annualised rate or trend
  is derived.
- One sale reported on different amount bases (for example the buyer's gross
  price and the seller's net proceeds) is not a conflict. Both observations
  are kept and linked. The buyer-price observation represents the sale; the
  other keeps its own permissions for display but is not used again in
  market statistics, comparables or calibration, so the sale is counted once.
- `usable_for_calibration` additionally requires domain-only scope, a
  converted price, `exact` or `rounded` precision, no blocking flag, a closing
  date, a buyer-price amount basis and a completed-sale evidence class.
- Market segments use the price tiers `< $100`, `$100–$999`, `$1k–$9,999`,
  `$10k–$99,999` and `$100k+`, compared only after conversion. Segment
  displays show the sample size; sparse segments read as insufficient
  comparable evidence, never as a trend.

## Current package

The **transitional reference package** (`approved-comps.v1.json`) is
generated by `scripts/dive/build_reference_package.py` from the Sprint 1A
research registry. Every record has `calibration_eligible: false`; it
supports contextual comparables only. Neither the package nor the registry
is published or tracked in this repository while source rights are
reviewed: both are kept privately and read through
`SOHADOT_PRIVATE_EVIDENCE_DIR` (see `scripts/private_evidence.py`). The
public tool shows an insufficient-evidence state until an approved export
with display rights is published. Tests use synthetic packages.

## Aggregate statistics

Aggregate resources (for example NameBio RetailStats or TLDStats) may be
added as `data/dive/evidence/aggregate-stats.v1.json` only after their terms
of use are confirmed for this purpose. Aggregates are displayed as aggregates,
with source and version, and never as individual transactions or coefficients.
Each aggregate carries its provider, locator, snapshot date, cohort, channel,
extension, date range, threshold, count, measure, currency and permission.
Figures from different providers are never pooled, overlapping windows are
never summed, a median is never derived from a mean, and no individual
record is reconstructed from an aggregate. Aggregates are not used for
pricing, validation or model training.
No aggregate file is published at present.

## Export tool

`scripts/dive/export_package.mjs` turns a private intake file into a package
that follows this contract. The intake is prepared from the private registry
with columns named after contract fields (`source_reference.url`,
`permissions.public_display`, `classification.language`; list fields separated
by `;`). The tool never reads the registry itself.

| Rule | Effect |
|---|---|
| Location | the intake must be outside the repository; a private package is written only outside it; a public package only directly into `data/dive/evidence/*.json`. Paths are resolved through symbolic links and `..`, so neither can carry a file across the repository boundary; an existing link is never written through, and the file is opened without following links |
| Allowlist | only the record fields in this contract are kept; every other column is dropped |
| Permissions | fail closed: a missing or unrecognised value is `false`; an eligibility flag never exceeds its permission (`display_eligible` needs `public_display`, `calibration_eligible` needs `calibration`) |
| Private links | any Google Docs, Drive or Sheets link, or another private document link, aborts the export, with the same field-names-only message as for credentials |
| Credentials | credential-like text in an exported field (an API key, password or secret-key marker, a bearer token, a PEM private key) aborts the export. The message gives only the field names and how many kept records carry them, never a record identifier, a domain or the matched text |
| Path names | Windows reserved device names (`CON`, `NUL`, `COM1`, `LPT1` …, with or without an extension) and names ending in a dot or space are refused in the intake and output paths on every system, because Windows maps them to a device or rewrites them |
| Public target | only records with display eligibility, `public_display` and `automated_ingestion`; links to records that are not exported are removed so the package does not refer to them |
| Private target | only records named in an explicit transaction-ID allowlist (`--allow`, required) **and** carrying `private_validation`; `descriptive_analysis` alone never qualifies. Every record needs established source rights (`license_basis` not `restricted` or `not_established`), a source reference and a provenance `lineage`, or nothing is written. Only the minimum necessary fields are kept (identity, amount and basis, completion, mechanism and scope, date kind and bounds, provenance, rights and permission verdicts); notes, tags and classification are dropped. `visibility: "private"`, owner-only file permissions, never committed or deployed |
| Purpose | `--purpose integration` (default) labels the package `private_integration_check`: it may only be used to verify the integration path. `--purpose holdout` labels it `private_validation`, the only purpose a financial holdout run accepts |
| Withheld records | the package and the console name no withheld record and do not count them; links to records outside the batch are removed. Diagnostics (private-link aborts, narrowed eligibility flags, dropped columns) are computed on exported records only |
| Output file | written to a new owner-only (`0600`) file created exclusively beside the target, synced and renamed over it, so an existing file's wider permissions never carry over. An existing output that is a symbolic link, a hard link to another file or not a regular file is refused |
| Synthetic data | `--synthetic` labels the package `synthetic: true`; records with a `SYN-` identity need it, and synthetic and real records are never mixed. A synthetic package is refused as production evidence and as a financial holdout |
| Validation | the package is checked with `validatePackage()` (production rules for a public package) and is not written if any error remains |

### Before any real-data operation

The export tool verifies location, permissions, allowlists, credentials and atomic owner-only writes itself. The following are prerequisites it cannot verify, and each must be confirmed by the operator before a real (non-synthetic) record is exported:

| Prerequisite | Status |
|---|---|
| Rights binding: each record's rights basis refers to a licence or permission document the operator holds | not implemented in the tool; checked by the registry reviewers |
| Disk encryption of the machine and folder holding intake files and private packages | to be confirmed by the operator |
| Encrypted backup of private packages, or a decision that packages are disposable and regenerated from the registry | to be confirmed by the operator |
| Atomic writes and path isolation | implemented (see *Output file*, *Location* and *Path names*) |
| Real imports, financial holdout and production calibration | disabled until separately authorised |

The package carries `contract_revision: "1.4"`, `record_count` (exported records only) and a
`content_sha256` over its sorted records. A public package then goes through
a pull request, CI validation and General Management review like any other.
