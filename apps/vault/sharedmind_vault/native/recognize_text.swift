// Fixed local image recognizer. No paths, URLs, model instructions, or file writes.
import Foundation
import Vision
import ImageIO
import CryptoKit

enum RecognitionError: Error { case invalid }

@main
struct RecognizeText {
    static func main() {
        do {
            var input = Data()
            while let block = try FileHandle.standardInput.read(upToCount: 16 * 1024), !block.isEmpty {
                guard input.count + block.count <= 12 * 1024 * 1024 else { throw RecognitionError.invalid }
                input.append(block)
            }
            guard input.count <= 12 * 1024 * 1024,
                  let packet = try JSONSerialization.jsonObject(with: input) as? [String: Any],
                  let encoded = packet["image"] as? String,
                  let data = Data(base64Encoded: encoded),
                  data.count <= 8 * 1024 * 1024,
                  let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
                  CGImageSourceGetCount(source) == 1,
                  let uti = CGImageSourceGetType(source) as? String,
                  ["public.png", "public.jpeg"].contains(uti),
                  let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
                  let width = properties[kCGImagePropertyPixelWidth] as? Int,
                  let height = properties[kCGImagePropertyPixelHeight] as? Int,
                  width > 0, height > 0, width <= 6000, height <= 6000,
                  width * height <= 12_000_000 else { throw RecognitionError.invalid }
            let orientation = (properties[kCGImagePropertyOrientation] as? UInt32) ?? 1
            guard (1...8).contains(orientation) else { throw RecognitionError.invalid }
            let request = VNRecognizeTextRequest()
            request.recognitionLevel = .accurate
            request.usesLanguageCorrection = false
            if #available(macOS 13.0, *) { request.automaticallyDetectsLanguage = true }
            let handler = VNImageRequestHandler(data: data, orientation: CGImagePropertyOrientation(rawValue: orientation)!, options: [:])
            try handler.perform([request])
            let results = request.results ?? []
            guard results.count <= 500 else { throw RecognitionError.invalid }
            var lines: [[String: Any]] = []
            var text = ""
            for observation in results {
                guard let recognized = observation.topCandidates(1).first else { continue }
                if !text.isEmpty { text += "\n" }
                let start = text.unicodeScalars.count
                text += recognized.string
                guard text.unicodeScalars.count <= 30_000 else { throw RecognitionError.invalid }
                let box = observation.boundingBox
                lines.append([
                    "index": lines.count, "text": recognized.string,
                    "confidence": Double(recognized.confidence),
                    "start": start, "end": text.unicodeScalars.count,
                    "box": ["x": box.origin.x, "y": box.origin.y,
                            "width": box.width, "height": box.height]
                ])
            }
            let output: [String: Any] = [
                "engine": "apple_vision", "revision": request.revision,
                "format": uti == "public.png" ? "png" : "jpeg",
                "width": width, "height": height, "orientation": orientation,
                "image_sha256": SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined(),
                "text": text, "lines": lines,
                "coordinate_space": "normalized_bottom_left",
                "language_correction": false
            ]
            FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: output, options: [.sortedKeys]))
        } catch {
            // No input, paths, image text, or metadata in diagnostics.
            FileHandle.standardError.write(Data("Text recognition could not complete within the supported image limits.\n".utf8))
            exit(1)
        }
    }
}
