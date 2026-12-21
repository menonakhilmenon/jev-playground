#!/bin/sh
# Evaluate one lifter run end to end: export -> Node ORT inference -> GT + Commons (bake-off harness) -> summary.
#   sh scripts/lifter/eval-run.sh <run> [best.pt|model.pt]
set -e
RUN=$1; CK=${2:-best.pt}; TAG=${3:-$RUN}; M=lifter-$TAG; RES=out/lifter/eval/$TAG
LIFTER_FLIP=${FLIP:-0} out/lifter/venv/bin/python -I scripts/lifter/export.py out/lifter/runs/$RUN $CK out/lifter/runs/$RUN/eval.onnx > /dev/null 2>&1
npx tsx scripts/lifter/eval.ts infer --onnx out/lifter/runs/$RUN/eval.onnx --model $M
npx tsx scripts/videoguide-bakeoff.ts gt --models vision3d,$M --rts legacy,default,lifter --res $RES > $RES.gt.log 2>&1
npx tsx scripts/videoguide-bakeoff.ts reproj --models vision3d,$M --rts default,lifter --res $RES > $RES.reproj.log 2>&1
npx tsx scripts/lifter/report.ts --res $RES --model $M | tail -1
