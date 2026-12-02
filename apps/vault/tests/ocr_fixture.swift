// Synthetic fixture only. Emits generated image bytes on stdout, never a file.
import Foundation
import CoreGraphics
import CoreText
import ImageIO
let context = CGContext(data: nil, width: 1200, height: 320, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
context.setFillColor(CGColor(gray: 1, alpha: 1))
context.fill(CGRect(x: 0, y: 0, width: 1200, height: 320))
let attributes = [kCTFontAttributeName: CTFontCreateWithName("Helvetica" as CFString, 48, nil), kCTForegroundColorAttributeName: CGColor(gray: 0, alpha: 1)] as CFDictionary
for (text, y) in [("SYNTHETIC LOCAL IMAGE 4827", 205), ("I prefer green tea.", 100)] {
    context.textPosition = CGPoint(x: 45, y: y)
    CTLineDraw(CTLineCreateWithAttributedString(CFAttributedStringCreate(nil, text as CFString, attributes)), context)
}
let image = context.makeImage()!
let jpeg = CommandLine.arguments.contains("jpeg")
let data = NSMutableData()
let destination = CGImageDestinationCreateWithData(data, (jpeg ? "public.jpeg" : "public.png") as CFString, 1, nil)!
CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.95] as CFDictionary)
guard CGImageDestinationFinalize(destination) else { exit(1) }
FileHandle.standardOutput.write(data as Data)
