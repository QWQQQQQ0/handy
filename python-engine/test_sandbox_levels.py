"""Temporary sanity test for the three-tier exec_python sandbox model."""
import sys
sys.path.insert(0, ".")

from engine.sandbox import _handle_exec_python

WHITELIST = ["openpyxl", "docx", "pptx", "httpx", "PIL"]

def run(code, **kwargs):
    return _handle_exec_python({"code": code, **kwargs})

results = []
def check(label, ok):
    results.append((label, ok))
    print(("PASS" if ok else "FAIL"), "-", label)

# ── code level (default): allowAllImports=false, fullBuiltins=false ──
r = run("import json; result='ok'", allowedImports=WHITELIST)
check("code: import json (SAFE_STDLIB) succeeds", r["success"] is True)

r = run("import os", allowedImports=WHITELIST)
check("code: import os blocked (DENY)", r["success"] is False and "not allowed" in r["error"])

r = run("import subprocess", allowedImports=WHITELIST)
check("code: import subprocess blocked (DENY)", r["success"] is False)

r = run("import pandas", allowedImports=WHITELIST)
check("code: import pandas blocked (not whitelisted)", r["success"] is False and "not allowed" in r["error"])

r = run("result = repr(1)")
check("code: repr() blocked (restricted builtins)", r["success"] is False)

# whitelist gate: docx is in whitelist → import succeeds (docx is installed here)
r = run("import docx; result='ok'", allowedImports=WHITELIST)
check("code: import docx succeeds (whitelist + installed)", r["success"] is True)

# without whitelist, docx is blocked
r = run("import docx", allowedImports=[])
check("restricted: import docx blocked (empty whitelist)",
      r["success"] is False and "not allowed" in r["error"])

# ── free level: allowAllImports=true, fullBuiltins=true ──
r = run("result = repr([1,2])", allowAllImports=True, fullBuiltins=True)
check("free: repr() works (full builtins)", r["success"] is True and r["result"] == "[1, 2]")

r = run("result = format(255, 'x')", allowAllImports=True, fullBuiltins=True)
check("free: format() works", r["success"] is True and r["result"] == "ff")

r = run("import json; result='ok'", allowAllImports=True, fullBuiltins=True)
check("free: import json works", r["success"] is True)

r = run("import os", allowAllImports=True, fullBuiltins=True)
check("free: import os STILL blocked (DENY preserved)", r["success"] is False and "not allowed" in r["error"])

r = run("import subprocess", allowAllImports=True, fullBuiltins=True)
check("free: import subprocess STILL blocked", r["success"] is False)

r = run("import ctypes", allowAllImports=True, fullBuiltins=True)
check("free: import ctypes STILL blocked", r["success"] is False)

# DENY covers submodule path too (import os.path → root 'os')
r = run("import os.path", allowAllImports=True, fullBuiltins=True)
check("free: import os.path blocked (root os)", r["success"] is False)

print()
print(f"TOTAL: {sum(1 for _, ok in results if ok)}/{len(results)} passed")
sys.exit(0 if all(ok for _, ok in results) else 1)
