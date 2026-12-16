"""Render a review-only workflow locally. No network, dispatch or ref writes."""
from hashlib import sha256
import json
from pathlib import Path
import re
import sys

BASE = "4bb85ff5c3e7f079f3fadd6cb5aed555790c7f5ab5f76eefacf51ed15624f3a3"
SOURCE = "f16e7b9510ba61640d44e950282abcacc4377911"
STOCK = "2e1c7e3c1ed343ac7fd85ca1ce20d3691d3f6805"
STOCK_APK = "b903c7ed434cf2d228eba45a71e3d506b8a7d270bb5f3fa4339f1e459b2f2ed6"


def render(base, approval, receipt, notes):
    if sha256(base).hexdigest() != BASE:
        raise ValueError("Protected workflow changed")
    pins = json.loads(approval)
    for key, pattern in {
        "client_id": r"[a-zA-Z0-9._-]{1,128}",
        "app_id": r"[1-9][0-9]{0,17}",
        "draft": r"[1-9][0-9]{0,17}",
        "live_sha256": r"[0-9a-f]{64}",
        "notes_sha256": r"[0-9a-f]{64}",
    }.items():
        if not re.fullmatch(pattern, pins[key]):
            raise ValueError(key)
    if pins["draft"] == "484789171" or not notes.strip() or sha256(notes).hexdigest() != pins["notes_sha256"]:
        raise ValueError("New draft and exact approved notes required")
    if sha256(receipt).hexdigest() != pins["live_sha256"]:
        raise ValueError("Unapproved live receipt")
    proof = json.loads(receipt)
    if (proof["source"] != SOURCE or proof["client_id"] != pins["client_id"]
            or proof["app_id"] != pins["app_id"] or proof["live_cross_platform_passed"] is not True):
        raise ValueError("Live evidence does not match deployment")

    s = base.decode()
    # The historical editor test and its source remain pinned to the shipped build.
    s = s.replace("expected_source='" + STOCK, "expected_source='" + SOURCE)
    s = s.replace('test "$SOURCE_SHA" = ' + STOCK, 'test "$SOURCE_SHA" = ' + SOURCE)
    s = s.replace("approved_draft='484789171'", "approved_draft='%s'" % pins["draft"])
    s = s.replace("89ca1dcd33da9fc0d5731715ab4fe4c2a196b3bbde987d058520bac16cca67fe", pins["notes_sha256"])
    s = s.replace("0.2.2", "0.2.3").replace("0.2.1", "0.2.2")
    s = s.replace("versionCode='44' versionName='0[.]2[.]2'", "versionCode='45' versionName='0[.]2[.]3'")
    s = s.replace("stock_code = 43 if mode == \"upgrade\" else 44", "stock_code = 44 if mode == \"upgrade\" else 45")
    s = s.replace("install(sys.argv[2], 44,", "install(sys.argv[2], 45,")
    s = s.replace("code 44", "code 45").replace("code 43", "code 44")
    s = s.replace("code44", "code45").replace("code43", "code44")
    s = s.replace("8c0fbec60f4794e36effe98ba428db556f657dd9434f07ea36d33c1f463dd6a0", STOCK_APK)
    gate = '          test "$INPUT_DIGEST" = "$expected_digest"'
    s = s.replace(gate, gate + """
          gh api "repos/$GITHUB_REPOSITORY/contents/android-update.json?ref=release/android-next" --jq .content |
            base64 -d | jq -e '.applicationId=="com.vaultor.app.next" and .versionCode==44
              and .versionName=="0.2.2" and .abi=="arm64-v8a" and .minimumApi==36
              and .sha256=="b903c7ed434cf2d228eba45a71e3d506b8a7d270bb5f3fa4339f1e459b2f2ed6"
              and .signerSha256=="488d6f28788b52c86d242f43456e33c80765a64846fda73353b8e5f369e3f72d"' >/dev/null
          gh api "repos/$GITHUB_REPOSITORY/actions/runs/49876431315" |
            jq -e '.head_sha=="a22de664f734c2c5b1ab4f663655a0d426fbcd2a"
              and .path==".github/workflows/android-023-integration.yml"
              and .head_branch=="codex/android-023-sync-upgrade-qa"
              and .event=="push" and .conclusion=="success"' >/dev/null
          gh api "repos/$GITHUB_REPOSITORY/actions/jobs/153700176476" |
            jq -e '.run_id==49876431315 and .name=="qualify" and .conclusion=="success"' >/dev/null""")
    step = "      - name: Build confined unsigned input once\n        env:"
    s = s.replace(step, step + """
          # Reviewed live receipt SHA-256 %s
          VAULTOR_SYNC_GITHUB_PUBLIC_CLIENT_ID: '%s'
          VAULTOR_SYNC_GITHUB_PUBLIC_APP_ID: '%s'""" % (pins["live_sha256"], pins["client_id"], pins["app_id"]))
    end = '          wait("Highlights opened", text_contains("Color meanings"))'
    return s.replace(end, end + """
          open_library()
          tap(wait("Library menu", lambda n: n.get("content-desc") == "Library options"))
          tap(wait("Synced Library", text_contains("GitHub Synced Library")))
          wait("Offline entry", text_contains("Connect GitHub"))""")


if __name__ == "__main__":
    base, approval, receipt, notes, output = map(Path, sys.argv[1:])
    result = render(base.read_bytes(), approval.read_bytes(), receipt.read_bytes(), notes.read_bytes())
    with output.open("x") as stream:
        stream.write(result)
