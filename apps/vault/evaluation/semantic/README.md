# English paraphrase retrieval on this Mac

A fictional journal contains twenty owner-approved notes about field recording and daily routines. Each method retrieved at most five entries from the same bank. Apple's on-device language model selected one entry or abstained. Every selected passage was checked against the original source message.

| Question set | Words, source in top five | English embeddings, source in top five | Words, correct answer | Embeddings and verification, correct answer | Words, correct abstentions | Embeddings and verification, correct abstentions |
| --- | --- | --- | --- | --- | --- | --- |
| Initial paraphrases | 2/12 | 9/12 | 2/12 | 9/12 | 6/6 | 6/6 |
| Additional questions | 4/8 | 6/8 | 4/8 | 6/8 | 6/6 | 5/6 |

The initial questions deliberately use different wording from the notes. The first embedding run selected a teaching schedule for a question about holiday closures. We added a second, independent model session that checks whether the proposed note directly states the requested relationship. We then wrote the additional questions. The verifier still selected a key-storage location for a question about who gave the owner the keys. The app shows the actual approved wording for inspection. It never routes a result from this lookup directly to another person.

The ranking adapter uses the installed [Apple English sentence embedding](https://developer.apple.com/documentation/naturallanguage/nlembedding/sentenceembedding(for:)), revision 1 with 512 dimensions on the tested Mac. It compares unit-normalized vectors for the question and approved title plus wording. Python checks bank access and wording again following inference. Embeddings and model queries are transient. The keyword method remains the default.

The full [initial run](observed.json), [additional run](additional.json) and [initial run before the verification step](baseline.json) contain all source texts, rankings and decisions. These small fictional sets measure this retrieval workflow on macOS 27.0.1. They do not establish accuracy for real personal archives or other languages.

```sh
uv run --locked --project apps/vault python apps/vault/evaluation/semantic/trial.py
uv run --locked --project apps/vault python apps/vault/evaluation/semantic/trial.py --group additional
```
