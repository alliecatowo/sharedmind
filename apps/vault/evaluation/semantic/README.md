# English paraphrase retrieval on this Mac

A fictional journal contains twenty owner-approved notes about field recording and daily routines. A separate fictional observatory bank contains eighteen new notes and uses different questions. Each method retrieved at most five entries from the selected bank. For this benchmark, Apple's on-device language model selected one entry or abstained from both shortlists. The embedding arm also used the relationship verifier. The app's ordinary keyword mode shows its matching notes. Every selected passage in the benchmark was checked against the original source message.

| Question set | Words, source in top five | English embeddings, source in top five | Words, correct answer | Embeddings and verification, correct answer | Words, correct abstentions | Embeddings and verification, correct abstentions |
| --- | --- | --- | --- | --- | --- | --- |
| Initial paraphrases | 2/12 | 9/12 | 2/12 | 9/12 | 6/6 | 6/6 |
| Additional questions | 4/8 | 6/8 | 4/8 | 6/8 | 6/6 | 5/6 |
| Observatory questions | 11/12 | 11/12 | 11/12 | 11/12 | 5/10 | 10/10 |

The initial questions deliberately use different wording from the notes. The first embedding run selected a teaching schedule for a question about holiday closures. We added a second, independent model session that checks whether the proposed note directly states the requested relationship. We then wrote the additional questions. The verifier still selected a key-storage location for a question about who gave the owner the keys. A trial requiring an additional verbatim answer and supporting clause repeated that mistake, so this release keeps the existing verifier. The observatory fixture was committed before its first run and did not guide changes to the selector. The viewer shows the selected wording and offers a link to the reviewed source.

The ranking adapter uses the installed [Apple English sentence embedding](https://developer.apple.com/documentation/naturallanguage/nlembedding/sentenceembedding(for:)), revision 1 with 512 dimensions on the tested Mac. It compares unit-normalized vectors for the question and approved title plus wording. Python checks bank access and wording again following inference. Embeddings and model queries are transient. The keyword method remains the default.

The saved runs contain the fictional texts, rankings and decisions. The counts describe these small synthetic sets on macOS 27.0.1. Accuracy on real personal archives and other languages remains unmeasured. [Initial run](observed.json) · [Additional run](additional.json) · [Observatory run](observatory-observed.json) · [Initial run before verification](baseline.json)

```sh
uv run --locked --project apps/vault python apps/vault/evaluation/semantic/trial.py
uv run --locked --project apps/vault python apps/vault/evaluation/semantic/trial.py --group additional
uv run --locked --project apps/vault python apps/vault/evaluation/semantic/trial.py --group observatory
```
