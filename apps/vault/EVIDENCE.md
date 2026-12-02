# Local evidence proposals

The compiler runs on the local archive without a model, network access, or external services. It proposes excerpts for a person to review. A candidate is a quote from one message, with its source and the rule that matched it. Compilation leaves the archive intact and grants no access to the quotes.

The initial rules cover a narrow set of English phrases:

| Kind | Example |
| --- | --- |
| Preference | “For tea, I prefer jasmine.” |
| Standing instruction | “When I ask about recipes, please list the weight in grams.” |
| Project decision | “For project River, we decided to use SQLite.” |
| Correction | “Actually, for tea, I prefer oolong.” |

Only visible messages with the user role on the selected active branch can contribute evidence. The compiler skips recognizable markup, quoted or attributed material, roleplay, and uncertain contexts. The filter applies to the whole message when a later sentence could belong to that context. It can miss implicit preferences, other languages, statements longer than 600 characters, and genuine statements in a mixed or formatted message. It can also miss ambiguous context such as unmarked irony. Review every proposal before relying on it.

A possible correction points to the nearest earlier candidate in the same conversation with the same explicit topic or the exact value named in a retraction. Matching compares Unicode-normalized, case-folded text with whitespace collapsed, without interpreting synonyms. A review flag keeps both candidates and leaves the decision to the reviewer. The compiler never decides which statement is current.

## Reproducing a run

Call `compile_messages(iterable)` with one immutable conversation version at a time. The iterator yields `CompileMessage` objects with stable conversation and message IDs, normalized message text, role, active-branch and visibility flags, and a sequence derived from the archive's parent links. The compiler consumes the iterator once and returns evidence, coverage, review flags, and counts. Repeating the run with identical records, the same rules version, and the same Python Unicode tables yields identical results, including when iterator order varies.

Evidence offsets refer to the exact input text string, rather than the enclosing export JSON. They are zero-based Unicode code point offsets with an exclusive end. SHA-256 digests cover the UTF-8 source string and the exact quoted slice. The stable candidate ID includes the rules version, matched rule, source IDs, offsets, and both digests. For coverage of malformed input with isolated surrogates, the digest uses UTF-8 with Python's `surrogatepass` and the text cannot produce a candidate.

Every supplied message receives a coverage row with its role, branch, visibility, candidate count, and one reason. Ineligible messages are marked `inactive_branch`, `hidden`, or `non_user_role`. Other reasons include `no_text`, `invalid_text`, `structured_or_quoted`, `excluded_context`, `uncertain_context`, `statement_too_long`, and `no_supported_pattern`. `unsupported_language` is used when no rule matches and a simple script check finds mostly non-Latin letters. Messages with successful matches show `candidate_found`. Coverage describes the run's input and supported rules.
