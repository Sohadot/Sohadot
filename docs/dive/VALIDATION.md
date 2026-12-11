# Validation framework

Relevance and price accuracy are validated separately (`js/dive/validation.js`,
runner `scripts/dive/validate.mjs`, report `research/dive/validation-report.v1.json`).

## Design

| Area | Method |
|---|---|
| Temporal holdout | train on sales before a cutoff, test on later sales (`temporalSplit`) |
| Leakage | test sales of a name, or of the same label on another extension, seen in training are removed (`leakageControl`); duplicates and corrections are blocked by the evidence contract |
| Retrieval | labelled query–candidate pairs (A–E): precision of shown comparables, irrelevant-comparable rejection, recall of relevant ones, calibration-pool precision, exact-class agreement, nDCG@5 |
| Price accuracy | log10 error of the geometric centre, median absolute error, signed bias, over/undervaluation beyond 2×, share within 2×, interval coverage, abstention rate, all with sample sizes and a minimum (`priceMetrics`) |
| Segments | by extension, language, category, confidence and sale year (`breakdown`); one group per sale year, with no fixed dividing year |
| Intervals | residual quantiles measured on independent evidence (`residualQuantiles`) |
| Neutrality | SOHADOT-held names paired with structurally matched independent names must receive identical treatment; no module may read portfolio data; no curated term may match an owned non-dictionary label |

The independent holdout must contain names outside the SOHADOT portfolio and
real, eligible transactions; synthetic data is never evidence of accuracy, and
no expected valuation is set for any SOHADOT-held name.

### Time in validation

The holdout cutoff is a validation device that keeps later prices out of
earlier estimates; it is not a market dividing line. Results are reported for
every sale year with its own sample size, and once eligible evidence allows,
the same evaluation is repeated at several cutoff years so that no single
period decides the result (`multiple_cutoffs` in the report; on synthetic
data only, until an eligible holdout exists). Recorded prices are never adjusted:
validation compares nominal prices, and any inflation or period effect must be
measured on eligible evidence before it is modelled, not assumed.

### Own-domain sales history (private experiment)

A domain's own earlier sales are kept apart from comparables of other domains.
`assessOwnHistory` lists each one with its limits (calibration clearance,
scope, mechanism, closing date, time since the sale) and is inactive. The
private experiment `ownHistoryPairs` measures how far later sales sit from
earlier ones, only on explicit, accepted resale links between records cleared
for the purpose, in the same currency, mechanism and amount basis; only the
earlier sale is used for the later target. An earlier sale never sets a
floor, a ceiling or an appreciation multiplier. Current status: not run (no
eligible linked pairs).

### Relevance labels versus eligibility

Reviewers label relevance by meaning, industry, structure and extension. The
engine therefore reports its relevance class before eligibility
(`semanticClass`) separately from what it shows after scope, rights and
evidence rules: a related bundle sale keeps its semantic class but is
excluded from comparison. Label agreement is reported on the full A–E scale
and on the display gate (A–C shown as context or better, D–E not shown),
because the full scale is sensitive to how unlabelled pairs default (E or D).

## Gates in CI

`node scripts/dive/validate.mjs` fails when ownership neutrality fails or when
any irrelevant comparable is shown or not rejected on the labelled set.

## Current results (engine 3.0.0, 9 December 2026)

| Check | Result | Note |
|---|---|---|
| Retrieval, labels v0 (single reviewer), 19 queries, 323 pairs | precision of shown 1.0; irrelevant rejection 1.0; recall 0.733; nDCG@5 0.803; exact-class agreement 0.353 | most disagreements are E-labelled pairs predicted D; neither is shown or used |
| Price accuracy on real data | **not run** | no calibration-eligible transactions; holdout `NOT_READY` |
| Synthetic code-path run | 29/32 answered; interval coverage 0.448; median abs log10 error 0.221 | exercises the code only; says nothing about real accuracy |
| Ownership neutrality | PASS | |

## Activation of financial estimates

`data/dive/calibration.json` stays `INACTIVE` until all of the following exist:
calibration-eligible records in an approved package; a FROZEN independent
holdout; a validation report on that holdout with status ACCEPTED; and numeric
thresholds (`min_comparables_per_estimate`, `min_segment_validation_sample`,
`max_interval_ratio`) set by General Management. The disclosure validator fails
the build if the status changes without them.

## Independent validation process (proposed for approval)

1. **Approved export.** A package of calibration-eligible records is exported
   from the private registry under the evidence contract (revision 1.1
   observation metadata included) and reviewed by two people before release.
2. **Holdout selection.** Someone other than the person tuning the method
   picks a temporal cutoff. Every eligible sale after the cutoff, plus every
   earlier sale of the same names or labels, goes to the holdout. The holdout
   contains names outside the SOHADOT portfolio and is never used to tune.
3. **Freeze.** The method version (`method_version` in `calibration.json`)
   and the holdout's record identifiers and checksum are recorded, and the
   holdout status becomes `FROZEN`. Any later method change needs a new
   holdout or a new cutoff.
4. **Relevance labels.** Two reviewers label the holdout query–candidate
   pairs independently; agreement is reported (Cohen's kappa) and
   disagreements are resolved before scoring.
5. **One evaluation.** `scripts/dive/validate.mjs` runs once on the frozen
   holdout. All results are reported, including failed criteria, abstentions
   and segments below the minimum sample.
6. **Decision.** General Management accepts or rejects the report and, if it
   accepts, sets the thresholds. Only then may `calibration.json` change
   status; the disclosure validator enforces this.
7. **Re-validation.** Required for every new package version that adds
   eligible records, every method change, and at least once a year.

## Experimental threshold hypotheses (not activation criteria)

The figures below are **experimental hypotheses**, recorded in
`research/dive/threshold-hypotheses.v1.json`. They are not production
activation criteria: they never change `calibration.json`, where every
threshold remains `null`, and they activate nothing. They will be tested on
eligible independent evidence before any final threshold is proposed.

| Hypothesis | Metric | Region | Minimum sample |
|---|---|---|---|
| H1 | median absolute log10 error | ≤ 0.30 (within about 2×) | 30 answered sales |
| H2 | median signed log10 error | −0.10 to +0.10 (no bias beyond about 26%) | 30 answered sales |
| H3 | coverage of the nominal 80% interval | 0.70 to 0.90 | 30 answered sales |
| H4 | two-reviewer agreement on relevance classes (Cohen's kappa) | ≥ 0.60 | 50 labelled pairs |

Structural proposals tested alongside them: at least 5 comparables per
estimate (at least 3 Class A, from at least 2 independent lineages and 2
calendar years); at least 30 holdout sales before a segment gets its own
interval; an upper bound at most 4× the lower bound; a holdout of at least
100 eligible sales. The code enforces only the comparable count today.

### Statistical interpretation

- Every tested metric carries a 95% interval: the Wilson score interval
  for proportions (coverage, abstention) and a seeded percentile bootstrap
  with 2,000 resamples for medians and 1,000 for kappa, so a run is
  reproducible.
- **SUPPORTED** means the whole interval lies inside the hypothesised
  region; **CONTRADICTED** means the whole interval lies outside it;
  **INCONCLUSIVE** means the interval straddles a bound; **NOT_TESTED**
  means the sample is below its minimum. A point value inside the region
  with an interval that crosses a bound is not support.
- Precision limits are explicit: with 100 holdout sales, an observed
  coverage of 0.80 has a 95% interval of about 0.71 to 0.87, so H3 can only
  be supported with at least that many sales, and narrower regions would
  need far more.
- Results from the synthetic fixture are reported as "code path only" and
  never count for or against a hypothesis.
- Segments are judged separately. Many segments are tested at once, so a
  single SUPPORTED segment among many is treated as exploratory, not as
  evidence for that segment.
- Final thresholds are proposed only from SUPPORTED results on a frozen,
  independent holdout, and then set by General Management.

### Current status (engine 3.0.0)

H1 to H3: NOT_TESTED on production evidence (no calibration-eligible sales)
and NOT_TESTED on the synthetic code path (29 answered sales, below 30).
H4: pending an independent second reviewer.

## Second relevance review

A second reviewer labels the same query–candidate pairs in
`tests/fixtures/dive/relevance-labels.v0.second-reviewer.json`, without
seeing the first labels. `scripts/dive/validate.mjs` reports Cohen's kappa
with its interval and counts every material disagreement (one reviewer would
show the candidate as A to C and the other would not).

Both label files name the domains in the private comparable package, so
they are kept in the private evidence directory (`SOHADOT_PRIVATE_EVIDENCE_DIR`,
same relative paths), not in this repository. The published report keeps
aggregate retrieval metrics and disagreement counts only; the per-pair
disagreement lists are written to the private directory. Neither file is
overwritten; disagreements are resolved by recorded decision, not by
averaging.

## Open items

- The second relevance review (H4).
- An independent holdout drawn from approved exports of the private registry.

## Private integration-path verification

`node scripts/dive/validate.mjs --private-integration <pkg.json> --private-out <report.json>`
checks that an approved private package travels through the contract, the
permission checks and normalisation as expected: the contract is valid, the
record count matches, every record carries `private_validation`, nothing is
usable in the public context, and no link points outside the package. The
report holds counts of outcomes and of the reasons records are not usable. It
evaluates no price, produces no estimate and measures no performance, so it is
never evidence of valuation accuracy. Synthetic packages may be used here,
labelled as such. Both paths must be outside the repository.

## Private holdout run

A financial holdout is a separate run, and only for a real (non-synthetic)
package exported with `--purpose holdout`; an integration-only package is
refused.

`node scripts/dive/validate.mjs --private-package <pkg.json> --private-out <report.json>`
scores the records of a private package that are cleared for
`private_validation` against the public engine and its approved evidence.
Both paths must be outside the repository. Records whose name (or label) is
already in the public evidence are removed first (leakage control). The report
holds aggregate metrics only (counts, abstention, error and interval coverage)
and never record-level data. It is evidence for review; it does not activate
calibration, and the public validation report is not changed by this run.

## Holdout validation of the indicative estimate

`js/dive/indicative-validation.js` and `scripts/dive/validate_indicative.mjs` measure the
indicative estimate (`indicative.js`) on completed sales it has not seen.

- Input: completed sales approved for validation by the evidence reviewer
  (`rights.private_validation: true`), kept outside the repository at
  `research/valuation-evidence/indicative-validation/approved.v1.json`. Records without that right are
  refused; synthetic records are accepted only in tests.
- The engine adds each sale's extension, extension class, name type and profile level as it would
  for a visitor.
- Anchors are segment quantiles (p10–p90) of training sales only, with at least 10 sales per
  segment. No coefficient is fitted, and a held-out sale never informs its own estimate.
- Splits: leave-one-group-out, and a time split (training before a cutoff year, holdout from it).
  Repeated sales of a name and sales from the same disclosure form one group and always fall
  on the same side; in the time split a group with any sale from the cutoff year is held out whole.
- Reported:
  - coverage of the stated range;
  - median and mean absolute log10 error of the central value (0.30 is a factor of 2);
  - the share of sales within a factor of 2;
  - the abstention rate;
  - the largest change of a central value when one sale is removed.
- Profile test: the profile position is compared with the plain segment median, record by record.
  It counts as supported only when an exact one-sided sign test gives p < 0.05 and the mean error
  improves by at least 10%. Otherwise the mapping is reported as not supported by the evidence.
- Price basis: each run uses one market side and one basis. Gross and net runs use only sales of
  that basis. A reported-basis run (`completed_sale_reported`) uses every completed sale,
  including those whose source does not say gross or net, and says that the amounts may mix both.
  Published anchors still require a stated gross or net basis.
- Breakdowns: results are also reported per segment used and per evidence strength
  (`corroborated` by a source independent of the parties, `documentary_disclosure` by a party, for
  example in a regulatory filing, or `self_reported` without a document), so unmeasured segments
  are named and a reporting bias between kinds of evidence can be seen.
- A reported-basis estimate is labelled "reported transaction amount reference", separately from
  the end-user, wholesale and mixed scenario labels.
- Below 10 held-out estimates the error is reported as not measured, never as zero; this applies
  to every breakdown as well.
- Method comparison: on the same grouped holdout, four methods fixed in advance are compared:
  the median of all training sales, the segment median, the estimator's profile position, and the
  median of the 5 nearest training sales (structure, label length, extension and profile level;
  the distance is fixed in code). Each is compared with the plain median record by record. This
  measures methods; it does not select one. Choosing a method from it would need a separate,
  untouched test. A fifth entry measures the progressive fallback: segment anchors from the most specific to
  the broadest (individual sales are display-only and never form a figure). It reports the share of names that receive a figure, the coverage of the stated
  range and the evidence step each figure came from.
- Range: the stated range is where 80% of the reference sales fell (p10–p90 of a published
  aggregate distribution). Its width comes from the evidence, not from the fallback step;
  the profile only places the central value. Each figure reports its sample size, how far apart
  the range ends are and the measured error for its basis, or that it is not measured.
- Model-based fallback and past sales: when no eligible sale or distribution exists, a configured
  model basis (a cited published median and a cited p10/p90 spread for the extension, its class or
  the whole market) can give a model-based figure, labelled as not checked against transactions.
  Reported sales of the exact domain are listed apart from the estimate; the estimate is not set
  equal to them and a difference of more than a factor of 2 is explained. Neither has been
  validated, and no model basis or sale list is configured yet.
- Individual sales are display-only: the exact domain's documented sales and similar sales are
  shown with their source and match reason and are never inputs to the estimate. A public figure
  uses only a statistic published by its source.
- Paired coverage diagnostic: on the same grouped holdout, the progressive fallback and the
  extension-wide median are compared (the retired comparables-only method is reported as giving
  no figures). The diagnostic reports how
  many names receive a figure, and error, range coverage and range width on the cases all three
  share and, separately, on the cases the fallback adds. Controlled scenarios withhold
  same-structure sales or the name's linguistic data, and are reported apart from natural
  scarcity. A fifth entry measures the progressive fallback (segment anchors from the most specific to the
  broadest) and reports
  how many sales each step estimated and the share of held-out sales inside its range.
- Per-record rows are written privately (owner-only file); only aggregates are printed.
- The synthetic tests (`tests/dive/indicative-validation.test.mjs`) show that the harness measures,
  refuses and abstains as specified. They say nothing about market accuracy.

## Provisional sale-price model (release status PROVISIONAL_MODEL)

The provisional model (`js/dive/provisional.js`, configuration `provisional_model` in `data/dive/calibration.json`) is released under its own status, PROVISIONAL_MODEL. It is not validated, never carries ACCEPTED, and does not change the indicative estimate's `validation_status` or the financial calibration gate. Turning `provisional_model.release.provisional_release_authorized` to false removes every provisional figure.

**Scale.** No lawful source currently publishes an ordinary-market price distribution that DIVE may compute with. The model therefore uses an openly licensed aggregate, the URLV Domain Aggregate median of publicly reported sales (USD 11,599, trailing twelve months to November 2026, minimum USD 500; CC BY 4.0; https://domainaggregate.com/, MONTH IN REVIEW table, release UVDA-2026-11-94d23690b0), and uses it in this scenario as an upper-tail reference. The series is editorially selected and may miss undisclosed high-value sales; treating it as the top of the market is an assumption, not an established description of how its sales were selected. It is mapped to an assumed ordinary-market reference median by one explicit assumption: reported sales are the top fraction q of completed sales and log prices have spread s, so the reported median is the (1 − q/2) quantile and the reference median = published median / exp(s · z(1 − q/2)). With q = 0.05 and s = 1.5 the reference is about USD 610 for a name with neutral characteristics on .com. Over the grid q ∈ {0.02, 0.05, 0.15}, s ∈ {1.2, 1.5, 1.8} the reference ranges from about USD 180 to USD 2,100; every figure carries this scale sensitivity.

**Derivation of the reference median.** Let completed aftermarket sale prices X be log-normal, ln X ~ Normal(μ, s²), so the ordinary-market median is m = exp(μ). Assume publicly reported sales are the top fraction q of completed sales by price, that is, the sales above the (1 − q) quantile. Half of that top fraction lies above its own median, so the published median of reported sales M is the (1 − q/2) quantile of all completed sales: M = m · exp(s · z(1 − q/2)), where z is the standard normal quantile function. Hence m = M / exp(s · z(1 − q/2)). With M = 11,599, q = 0.05 and s = 1.5: z(0.975) = 1.95996, s · z = 2.93994, exp(2.93994) = 18.915, and m = 11,599 / 18.915 = 613.2, shown as about USD 610. q and s are assumptions, not measurements. Each name's figure is m times the name's multipliers, so changing m (the scale) scales every modelled name by the same factor and never reorders names; the scale is versioned and its scenarios are reported separately from the name's multipliers.

**Ranges and labels.** The model range (p10–p90 of the residual spread) is a spread of assumed outcomes for names with the same characteristics, and the scale scenarios show the figure under the other (q, s) assumptions. Neither is an observed percentile or a confidence interval. The likelihood-of-sale label is an unvalidated qualitative signal, not a probability.

**Weak-string class.** By founder-directed provisional policy (a threshold, not an empirical calibration), a name is shown as under USD 100 when it is an unpronounceable letter string or a letter–digit string of at least five characters with no recognised word of three or more letters, no acronym, no link to an industry, no geographic, multilingual or personal-name reading and no premium (scarcity) signal. The class is set by the name's characteristics, not by the scale, so it reads under USD 100 in every scale scenario. Absence from a dictionary or an unknown meaning alone never places a name in the class: coined pronounceable names, multilingual and transliterated names, places, acronyms and short codes, word compounds and short scarce strings keep their own signals. There is no registration-fee floor and no premium ceiling.

**Abstention.** Recognised commercial identities and look-alike (homograph) names, whose characters from another script imitate Latin letters, are not priced. The weak-string class needs positive evidence of incoherence (the structural test finds a letter string unpronounceable, or every run of letters in a letter–digit string is at most two letters or has no vowel); missing reading data never places a name in it.

**Defensibility.** The figure is a transparent, assumption-based indication: its inputs are a lawful published statistic and versioned assumptions, each visible beside the figure. It is not a validated estimate. The scale is uncertain by about a factor of 3 either way, and the multipliers are design assumptions, not measured effects. Fitting the reported tail itself (median and the share above USD 100,000) gives a log spread near 3.6, far wider than the body of the market: the top of the market is heavier-tailed than a log-normal, so premium names are not capped and their ranges widen.

**What would validate it.** Completed sales with computational rights, sampled without press selection (for example, a marketplace's full completed-sale export for a period), scored blind by the model: coverage of the p10–p90 range, median absolute log error by segment, and the ordering of weak, ordinary and premium names. Until then the status stays PROVISIONAL_MODEL.

