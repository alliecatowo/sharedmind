"""Assemble the local browser recording with explicit provenance and captions.

Requires an ffmpeg build with drawtext/libx264. Input contains only disposable
fictional footage. Output is a new directory; this never uploads or deploys.
"""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import textwrap

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('recording', type=Path)
parser.add_argument('--output', type=Path, required=True)
parser.add_argument('--ffmpeg', default=shutil.which('ffmpeg'))
parser.add_argument('--font', default='/System/Library/Fonts/Supplemental/Arial.ttf')
args = parser.parse_args()
if not args.ffmpeg:
    parser.error('Pass the path to ffmpeg with --ffmpeg')
args.output.mkdir(parents=True, exist_ok=True)
if any(args.output.iterdir()):
    parser.error('Output directory must be empty')
recording = json.loads((args.recording / 'recording-cuts.json').read_text())
scenes = recording['scenes']
# Optional release-tester-approved native stills: preserve their actual pixels, and
# identify the cutaways as stills rather than reconstructing native controls.
native = args.recording / 'native-stills.json'
if native.exists():
    scenes.extend(json.loads(native.read_text()))


def run(arguments):
    subprocess.run([args.ffmpeg, '-hide_banner', '-loglevel', 'error', '-nostdin', *arguments], check=True, timeout=120)


def timestamp(seconds):
    total = round(seconds * 1000)
    return f'{total // 3600000:02}:{total // 60000 % 60:02}:{total // 1000 % 60:02}.{total % 1000:03}'


elapsed = 0
transcript = []
vtt = ['WEBVTT', '']
for i, scene in enumerate(scenes):
    duration = max(7, scene.get('end', 0) - scene.get('start', 0))
    if 'image' in scene:
        duration = 9
        inputs = ['-loop', '1', '-i', str(args.recording / scene['image'])]
        provenance = 'NATIVE CHATGPT · STAGING · CROPPED STILL · FICTIONAL REVIEW ACCOUNTS'
        transform = 'scale=1280:888:force_original_aspect_ratio=decrease,pad=1280:888:(ow-iw)/2:(oh-ih)/2:color=0x101110'
    else:
        # Wall-clock cuts can include the next navigation while Playwright's
        # encoder catches up. Keep a short real action, then hold the screenshot
        # taken only after the assertions passed. Never freeze a loading frame.
        action_seconds = min(1.5, scene['end'] - scene['start'])
        verified = args.recording / f'{i+1:02}.png'
        inputs = ['-ss', str(scene['start']), '-t', str(action_seconds), '-i', recording['recordings'][scene['owner']], '-loop', '1', '-i', str(verified)]
        provenance = 'LOCAL SYNTHETIC MCP HOST · VERIFIED STILL HOLDS · NOT NATIVE CHATGPT'
        transform = (f'[0:v]setpts=PTS-STARTPTS,scale=1280:888,setsar=1,fps=25,trim=duration={action_seconds}[action];'
                     f'[1:v]scale=1280:888,setsar=1,fps=25,trim=duration={duration-action_seconds},setpts=PTS-STARTPTS[held];'
                     '[action][held]concat=n=2:v=1:a=0')
    files = {}
    for field, value in {'provenance': provenance, 'title': scene['title'], 'caption': textwrap.fill(scene['caption'], width=110)}.items():
        path = args.output / f'{i:02}-{field}.txt'
        path.write_text(value)
        # These are generated local paths, escaped for an ffmpeg filter argument.
        files[field] = str(path.resolve()).replace('\\', '\\\\').replace(':', '\\:').replace("'", "'\\''")
    font = args.font.replace(':', '\\:').replace("'", "'\\''")
    filters = [transform, 'pad=1280:1036:0:36:color=0x20291f',
               f"drawtext=fontfile='{font}':textfile='{files['provenance']}':fontcolor=0xd8edab:fontsize=17:x=20:y=9",
               f"drawtext=fontfile='{font}':textfile='{files['title']}':fontcolor=white:fontsize=23:x=20:y=940",
               f"drawtext=fontfile='{font}':textfile='{files['caption']}':fontcolor=white:fontsize=19:line_spacing=5:x=20:y=974"]
    run([*inputs, '-filter_complex', ','.join(filters), '-t', str(duration), '-r', '25', '-an', '-c:v', 'libx264', '-preset', 'fast', '-crf', '25', '-pix_fmt', 'yuv420p', str(args.output / f'{i:02}.mp4')])
    transcript.append({'time': f'{int(elapsed) // 60:02}:{int(elapsed) % 60:02}', 'start': round(elapsed, 3), 'title': scene['title'], 'caption': scene['caption'], 'kind': 'native-still' if 'image' in scene else 'synthetic-browser-recording'})
    vtt.extend([f'{timestamp(elapsed)} --> {timestamp(elapsed + duration)}', scene['title'], scene['caption'], ''])
    elapsed += duration
segments = args.output / 'segments.txt'
segments.write_text('\n'.join(f"file '{i:02}.mp4'" for i in range(len(scenes))) + '\n')
run(['-f', 'concat', '-safe', '0', '-i', str(segments), '-c', 'copy', '-movflags', '+faststart', str(args.output / 'sharedmind-messaging.mp4')])
run(['-ss', '10', '-i', str(args.output / 'sharedmind-messaging.mp4'), '-frames:v', '1', str(args.output / 'sharedmind-messaging-poster.webp')])
run(['-i', str(args.output / 'sharedmind-messaging.mp4'), '-an', '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '35', '-cpu-used', '5', '-row-mt', '1', str(args.output / 'sharedmind-messaging.webm')])
(args.output / 'sharedmind-messaging.vtt').write_text('\n'.join(vtt))
(args.output / 'transcript.json').write_text(json.dumps(transcript, indent=2, ensure_ascii=False) + '\n')
# Verify every synthetic chapter's held image against its assertion-verified
# capture after encoding. This detects blank/loading-frame holds automatically.
errors = []
for i, scene in enumerate(scenes):
    if 'image' in scene:
        continue
    common = ['-hide_banner', '-loglevel', 'error']
    held = subprocess.check_output([args.ffmpeg, *common, '-ss', '5', '-i', str(args.output / f'{i:02}.mp4'), '-vf', 'crop=1280:888:0:36,scale=64:44,format=gray', '-frames:v', '1', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'])
    original = subprocess.check_output([args.ffmpeg, *common, '-i', str(args.recording / f'{i+1:02}.png'), '-vf', 'scale=64:44,format=gray', '-frames:v', '1', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'])
    error = sum(abs(a-b) for a,b in zip(held,original)) / len(original)
    if len(held) != len(original) or error > 1:
        raise RuntimeError(f'Chapter {i+1} does not hold the verified screen: {error:.3f}')
    errors.append(error)
receipts = json.loads((args.recording / 'receipts.json').read_text())
receipts['renderedMediaChecks'] = {'verifiedBrowserChapterHolds': len(errors), 'maximumMeanGrayscaleError': round(max(errors), 3), 'threshold': 1}
(args.output / 'sharedmind-messaging-receipts.json').write_text(json.dumps(receipts,indent=2) + '\n')
print(f'Assembled {len(scenes)} explicitly labeled scenes, {elapsed:.2f} seconds. No upload performed.')
