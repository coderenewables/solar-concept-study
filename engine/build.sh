#!/usr/bin/env bash
# Builds sam_pv.wasm and sam_pv.js: SAM's detailed photovoltaic model (pvsamv1) and nothing else from SAM.
# Needs: emscripten 4.x on PATH, Eigen 3 headers (EIGEN=/path/to/eigen3), git, node (npx binaryen for wasm-opt).
# usage: EIGEN=/usr/include/eigen3 engine/build.sh [work folder]
set -euo pipefail
TAG=2026.7.3.r0.ssc.308            # the SAM core inside NREL-PySAM 8.0.0, so tests/parity.py can compare them
HERE=$(cd "$(dirname "$0")" && pwd); W=${1:-$HERE/../.engine-build}; mkdir -p "$W/obj"; W=$(cd "$W" && pwd); S=$W/ssc
[ -d "$S" ] || GIT_LFS_SKIP_SMUDGE=1 git clone -q --depth 1 --branch "$TAG" https://github.com/NREL/ssc "$S"
python3 - "$S" <<'P'
# Two edits: the module table keeps pvsamv1 only, and the table of optional equations (none are used by pvsamv1) is emptied.
import sys,re
S=sys.argv[1]
p=S+'/ssc/sscapi.cpp'; s=open(p).read(); a=s.index('static module_entry_info *module_table[] = {'); b=s.index('};',a)
open(p,'w').write(s[:a]+'static module_entry_info *module_table[] = {\n\t&cm_entry_pvsamv1,\n\t0 '+s[b:])
p=S+'/ssc/ssc_equations.h'; s=open(p).read(); m=re.search(r'(static\s+)?ssc_equation_entry\s+ssc_equation_table\s*\[\]\s*=?\s*\{',s)
if 'solar-concept-study' not in s:
    e=s.index('};',m.end()); open(p,'w').write(s[:m.end()]+' /* emptied for solar-concept-study */ { nullptr, nullptr, nullptr, nullptr, false } '+s[e:])
P
I="-I$S/shared -I$S/ssc -I$S/splinter/include -I$S/nlopt -I$S/lpsolve -I$S/rapidjson -I$S -I${EIGEN:?set EIGEN to the eigen3 include folder}"
X="-fwasm-exceptions -sSUPPORT_LONGJMP=wasm"
F="-O3 -DNDEBUG -D__UNIX__ -D__64BIT__ -std=c++17 -w $X"
export F I W
cc1() { o=$W/obj/$(basename "${1%.*}").o; [ "$o" -nt "$1" ] || em++ $F $I -c "$1" -o "$o"; }
export -f cc1
ls "$S"/shared/*.cpp "$S"/splinter/src/*.cpp "$S"/ssc/{core,common,vartab,sscapi,cmod_pvsamv1,cmod_battery,cmod_utilityrate5}.cpp \
  | grep -vE "ortools|ptes_chp|geothermal" | xargs -P"$(nproc)" -I{} bash -c 'cc1 "{}"'
em++ -O1 $X "$W"/obj/*.o -o "$W/sam_pv.js" -sMODULARIZE=1 -sEXPORT_NAME=createSamPv -sENVIRONMENT=web,worker,node \
  -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=2GB -sSTACK_SIZE=4MB -Wl,--gc-sections -Wno-js-compiler \
  -sEXPORTED_FUNCTIONS=_ssc_version,_json_to_ssc_data,_ssc_data_free,_ssc_module_create,_ssc_module_exec,_ssc_module_log,_ssc_module_free,_ssc_data_get_number,_ssc_data_get_array,_malloc,_free \
  -sEXPORTED_RUNTIME_METHODS=ccall,getValue,HEAPF64,stringToNewUTF8
${WASM_OPT:-npx -y -p binaryen@134.0.0 wasm-opt} -O3 --enable-exception-handling --enable-bulk-memory --enable-bulk-memory-opt --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals --enable-multivalue --enable-reference-types --enable-call-indirect-overlong --strip-debug --strip-producers "$W/sam_pv.wasm" -o "$HERE/sam_pv.wasm"
cp "$W/sam_pv.js" "$HERE/sam_pv.js"
ls -l "$HERE"/sam_pv.*
