import Foundation
import NaturalLanguage

struct Page: Decodable {
    let question: String
    let entries: [String]
}
struct Ranking: Encodable {
    let available: Bool
    let revision: Int
    let similarities: [Double?]
}

func unitLength(_ vector: [Double]) -> Double { sqrt(vector.reduce(0) { $0 + $1 * $1 }) }

@main struct RankMemories {
    static func main() {
        var input = Data()
        do {
            while let block = try FileHandle.standardInput.read(upToCount: 16 * 1024), !block.isEmpty {
                guard input.count + block.count <= 1024 * 1024 else { exit(2) }
                input.append(block)
            }
        } catch { exit(2) }
        guard let requests = try? JSONDecoder().decode([Page].self, from: input), requests.count <= 16 else { exit(2) }
        // Reading an already installed embedding never requests an asset download.
        let model = NLEmbedding.sentenceEmbedding(for: .english)
        var answers: [Ranking] = []
        for page in requests {
            guard page.question.count <= 800, page.entries.count <= 64,
                  page.entries.allSatisfy({ $0.count <= 4200 }) else { exit(2) }
            guard let model else {
                answers.append(Ranking(available: false, revision: 0, similarities: []))
                continue
            }
            guard let query = model.vector(for: page.question) else {
                answers.append(Ranking(available: true, revision: model.revision, similarities: page.entries.map { _ in nil }))
                continue
            }
            let queryLength = unitLength(query)
            let scores: [Double?] = page.entries.map { text in
                guard let vector = model.vector(for: text), vector.count == query.count else { return nil }
                let divisor = queryLength * unitLength(vector)
                guard divisor > 0 else { return nil }
                let dot = zip(query, vector).reduce(0) { $0 + $1.0 * $1.1 }
                return min(1.0, max(-1.0, dot / divisor))
            }
            answers.append(Ranking(available: true, revision: model.revision, similarities: scores))
        }
        guard let output = try? JSONEncoder().encode(answers) else { exit(3) }
        FileHandle.standardOutput.write(output)
    }
}
