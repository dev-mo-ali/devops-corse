"""Assemble k8s/cka-ckad.html (run from anywhere: python k8s/cka-ckad-src/build.py) from shell.html and parts/*.part.html.

  python build.py                 -> writes the real page and prints the coverage report
  python build.py --only ch03     -> writes scratch test page test-ch03.html (home + that part), assets by absolute URL
A part file has three sections, each optional, introduced by a marker line:
  <!--@CSS-->   component rules (already inside @layer components)
  <!--@HTML-->  one or more <section class="ch" ...> elements
  <!--@JS-->    plain JavaScript (wrapped in its own IIFE by this script)
"""
import io, json, os, re, sys, glob

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))   # this folder is <repo>/k8s/cka-ckad-src
MD = os.path.join(REPO, "k8s", "CKA + CKAD \u2014 Combined curriculum.md")
OUT = os.path.join(REPO, "k8s", "cka-ckad.html")


def read(p):
    with io.open(p, encoding="utf-8") as f:
        return f.read()


def curriculum():
    groups, cur = [], None
    for line in read(MD).splitlines():
        m = re.match(r"^# (.+)$", line)
        if m:
            cur = {"title": m.group(1).strip(), "sections": [], "items": []}
            groups.append(cur)
            continue
        if cur is None:
            continue
        if line.startswith("## Sources"):
            cur = None
            continue
        m = re.match(r"^\*\*(CKAD?) \u00a7(\d+)\*\* \u2014 (.+)$", line)
        if m:
            cur["sections"].append("%s \u00a7%s %s" % (m.group(1), m.group(2), m.group(3).strip()))
            continue
        m = re.match(r"^- (.+) \u2014 \*(.+)\*$", line)
        if m:
            refs = [r.strip() for r in m.group(2).split("\u00b7")]
            cur["items"].append({"title": m.group(1).strip(), "refs": refs})
    return groups


def expand_refs(s):
    out = []
    for x in re.split(r"[,\u00b7]", s):
        x = x.strip()
        if not x:
            continue
        m = re.match(r"^(CKAD|CKA)\s+(\d+)\.(\d+)(?:\s*-\s*(?:\d+\.)?(\d+))?$", x)
        if not m:
            out.append("BAD:" + x)
            continue
        a = int(m.group(3)); b = int(m.group(4)) if m.group(4) else a
        for n in range(a, b + 1):
            out.append("%s %s.%d" % (m.group(1), m.group(2), n))
    return out


def split_part(text):
    sec = {"CSS": "", "HTML": "", "JS": ""}
    cur = "HTML"
    for line in text.splitlines(keepends=True):
        m = re.match(r"^\s*<!--@(CSS|HTML|JS)-->\s*$", line)
        if m:
            cur = m.group(1)
            continue
        sec[cur] += line
    return sec


def main():
    only = None
    if "--only" in sys.argv:
        only = sys.argv[sys.argv.index("--only") + 1].split(",")
    shell = read(os.path.join(HERE, "shell.html"))
    parts = sorted(glob.glob(os.path.join(HERE, "parts", "*.part.html")))
    css, html, js = [], [], []
    for p in parts:
        name = os.path.basename(p)
        if only and not (name.startswith("ch00") or any(name.startswith(o) for o in only)):
            continue
        s = split_part(read(p))
        if s["CSS"].strip():
            css.append("      /* %s */\n%s" % (name, s["CSS"].rstrip()))
        html.append("\n<!-- ================= %s ================= -->\n%s" % (name, s["HTML"].rstrip()))
        if s["JS"].strip():
            js.append("/* %s */\n(() => {\n%s\n})();" % (name, s["JS"].rstrip()))
    groups = curriculum()
    # writers sometimes use max-@2xl: (silently ignored by Tailwind); the working form is @max-2xl:
    html = [re.sub(r"max-@(\w+):", r"@max-\1:", x) for x in html]
    page = shell.replace("/*__PART_CSS__*/", "\n".join(css))
    page = page.replace("<!--__CHAPTERS__-->", "\n".join(html))
    page = page.replace("/*__PART_JS__*/", "\n".join(js).replace("</script", "<\\/script"))
    page = page.replace("/*__CURRICULUM__*/[]", json.dumps(groups, ensure_ascii=False, separators=(",", ":")))

    # checks
    ids = re.findall(r'\sid="([^"]+)"', page)
    dup = sorted({i for i in ids if ids.count(i) > 1})
    covered = {}
    bad = []
    for m in re.finditer(r'data-refs="([^"]*)"', page):
        for r in expand_refs(m.group(1)):
            if r.startswith("BAD:"):
                bad.append(r)
            covered[r] = covered.get(r, 0) + 1
    want = [r for g in groups for it in g["items"] for r in it["refs"]]
    missing = [r for r in want if r not in covered]
    unknown = sorted(r for r in covered if r not in set(want) and not r.startswith("BAD:"))
    lessons = len(re.findall(r'class="lesson[ "]', page))

    if only:
        out = os.path.join(HERE, "test-%s.html" % "-".join(only))
        base = "file:///" + REPO.replace("\\", "/")
        page = page.replace('"../assets/', '"%s/assets/' % base).replace('"../favicon.svg"', '"%s/favicon.svg"' % base).replace('href="k8s.html"', 'href="%s/k8s/k8s.html"' % base)
    else:
        out = OUT
    with io.open(out, "w", encoding="utf-8", newline="\n") as f:
        f.write(page)
    print("wrote %s (%d KB), %d parts, %d lesson blocks" % (out, len(page.encode("utf-8")) // 1024, len(html), lessons))
    print("curriculum refs: %d wanted, %d covered, %d missing" % (len(want), len(want) - len(missing), len(missing)))
    if dup:
        print("DUPLICATE IDS:", dup)
    if bad:
        print("BAD REFS:", bad)
    if unknown:
        print("REFS NOT IN CURRICULUM:", unknown)
    if missing and not only:
        print("MISSING:", ", ".join(missing))
    if only:
        mine = [r for r in want if r in covered]
        print("this build covers %d refs" % len(mine))


if __name__ == "__main__":
    main()
