#!/bin/sh
# Evaluate an exported lifter ONNX end to end (Node ORT inference -> GT + Commons via the bake-off harness -> summary).
#   sh scripts/lifter/eval-onnx.sh <model.onnx> <tag>
set -e
ONNX=$1; TAG=$2; M=lifter-$TAG; RES=out/lifter/eval/$TAG
mkdir -p out/lifter/eval
npx tsx scripts/lifter/eval.ts infer --onnx $ONNX --model $M
npx tsx scripts/videoguide-bakeoff.ts gt --models vision3d,$M --rts legacy,default,lifter --res $RES > $RES.gt.log 2>&1
npx tsx scripts/videoguide-bakeoff.ts reproj --models vision3d,$M --rts default,lifter --res $RES > $RES.reproj.log 2>&1
npx tsx scripts/lifter/report.ts --res $RES --model $M | tail -1
