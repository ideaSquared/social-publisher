#!/bin/sh
# Makes connection-test.mp4, the video "Test this account" posts to TikTok.
# Needs ffmpeg with libx264, AAC and drawtext, and the DejaVu Sans fonts. Run from this folder:
#   sh make-test-video.sh
# Then regenerate the embedded copy with: node make-test-video-module.mjs (see test-video.ts).
set -eu
FONT=/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf
REG=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf
ffmpeg -hide_banner -y \
  -f lavfi -i "color=c=0xF4F1EA:s=540x960:r=30:d=4" \
  -f lavfi -i "anullsrc=r=44100:cl=mono" \
  -vf "drawtext=fontfile=${FONT}:text='Connection test':fontcolor=0x1F2933:fontsize=52:x=(w-text_w)/2:y=330,\
drawtext=fontfile=${FONT}:text='Social Publisher':fontcolor=0x1F2933:fontsize=36:x=(w-text_w)/2:y=420,\
drawtext=fontfile=${REG}:text='This post will be deleted':fontcolor=0x52606D:fontsize=28:x=(w-text_w)/2:y=520,\
format=yuv420p" \
  -t 4 -c:v libx264 -profile:v main -level 3.1 -preset veryslow -crf 30 -g 30 -r 30 \
  -c:a aac -b:a 16k -ar 44100 -ac 1 -shortest \
  -movflags +faststart -fflags +bitexact -flags:v +bitexact -flags:a +bitexact -map_metadata -1 \
  connection-test.mp4
