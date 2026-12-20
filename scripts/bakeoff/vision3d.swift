// Apple Vision 3D body pose (VNDetectHumanBodyPose3DRequest, macOS 14+) over the bake-off frame sets. Evaluation only.
//
//   swiftc -O scripts/bakeoff/vision3d.swift -o out/bakeoff/bin/vision3d
//   out/bakeoff/bin/vision3d out/bakeoff/manifest.json out/bakeoff/raw/vision3d [--only a,b]
//
// Manifest: [{name, files[]}] (scripts/videoguide-bakeoff.ts manifest). One VNSequenceRequestHandler per sequence (the
// request is stateful across frames). Per sequence writes <out>/<name>.json: per frame, for each of the 17 joints the
// model-space position (metres, relative to the root), the camera-relative position (cameraRelativePosition), the
// normalized image point (pointInImage, origin bottom-left), plus the head joints' full 4x4 transforms, bodyHeight and
// cameraOriginMatrix. Frames with no observation are null.
import AppKit
import Foundation
import Vision
import simd

let args = CommandLine.arguments
guard args.count >= 3 else { print("usage: vision3d manifest.json outdir [--only a,b]"); exit(1) }
let manifestPath = args[1], outDir = args[2]
var only: Set<String>? = nil
if let i = args.firstIndex(of: "--only"), i + 1 < args.count { only = Set(args[i + 1].split(separator: ",").map(String.init)) }
try? FileManager.default.createDirectory(atPath: outDir, withIntermediateDirectories: true)

struct Seq: Decodable { let name: String; let files: [String] }
let seqs = try JSONDecoder().decode([Seq].self, from: Data(contentsOf: URL(fileURLWithPath: manifestPath)))

let joints: [(String, VNHumanBodyPose3DObservation.JointName)] = [
  ("topHead", .topHead), ("centerHead", .centerHead), ("centerShoulder", .centerShoulder),
  ("leftShoulder", .leftShoulder), ("rightShoulder", .rightShoulder), ("leftElbow", .leftElbow), ("rightElbow", .rightElbow),
  ("leftWrist", .leftWrist), ("rightWrist", .rightWrist), ("spine", .spine), ("root", .root),
  ("leftHip", .leftHip), ("rightHip", .rightHip), ("leftKnee", .leftKnee), ("rightKnee", .rightKnee),
  ("leftAnkle", .leftAnkle), ("rightAnkle", .rightAnkle),
]

func mat(_ m: simd_float4x4) -> [Float] { [m.columns.0, m.columns.1, m.columns.2, m.columns.3].flatMap { [$0.x, $0.y, $0.z, $0.w] } }
func trans(_ m: simd_float4x4) -> [Float] { [m.columns.3.x, m.columns.3.y, m.columns.3.z] }

func cgImage(_ path: String) -> CGImage? {
  guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil) else { return nil }
  return CGImageSourceCreateImageAtIndex(src, 0, nil)
}

for s in seqs {
  if let o = only, !o.contains(s.name) { continue }
  let outPath = "\(outDir)/\(s.name).json"
  if FileManager.default.fileExists(atPath: outPath) && !args.contains("--fresh") { continue }
  let handler = VNSequenceRequestHandler()
  var frames: [Any] = []
  var ms: [Double] = []
  var found = 0
  for f in s.files {
    guard let img = cgImage(f) else { frames.append(NSNull()); continue }
    let req = VNDetectHumanBodyPose3DRequest()
    let t0 = Date()
    do { try handler.perform([req], on: img, orientation: .up) } catch { frames.append(NSNull()); continue }
    ms.append(Date().timeIntervalSince(t0) * 1000)
    guard let obs = req.results?.first else { frames.append(NSNull()); continue }
    found += 1
    var J: [String: Any] = [:]
    for (name, jn) in joints {
      guard let p = try? obs.recognizedPoint(jn) else { continue }
      var e: [String: Any] = ["pos": trans(p.position), "local": trans(p.localPosition)]
      if let c = try? obs.cameraRelativePosition(jn) { e["cam"] = trans(c) }
      if let ip = try? obs.pointInImage(jn) { e["img"] = [ip.x, ip.y] }
      if name == "centerHead" || name == "topHead" || name == "root" || name == "centerShoulder" {
        e["m"] = mat(p.position)
        if let c = try? obs.cameraRelativePosition(jn) { e["camM"] = mat(c) }
      }
      J[name] = e
    }
    frames.append(["j": J, "height": obs.bodyHeight, "heightEst": obs.heightEstimation == .measured ? "measured" : "reference", "camOrigin": mat(obs.cameraOriginMatrix), "conf": obs.confidence])
  }
  let avg = ms.count > 1 ? ms.dropFirst().reduce(0, +) / Double(ms.count - 1) : (ms.first ?? 0)
  let out: [String: Any] = ["name": s.name, "msPerFrame": avg, "frames": frames]
  let data = try JSONSerialization.data(withJSONObject: out)
  try data.write(to: URL(fileURLWithPath: outPath))
  print("[vision3d] \(s.name): \(found)/\(s.files.count) frames with a pose, \(String(format: "%.0f", avg)) ms/frame")
  fflush(stdout)
}
