"""ドライブの「受け取り」から、Stepwise に取り込み済みの原本を「取り込み済み」へ移す（docs/MATERIALS.md 5 章）。

2026-11-28 本人「このままでは、処理が完了したものもどんどんとドライブの『受け取り』に積み上がってしまいます」。
ふだんは Kura の外を読む役が取り込んだその場で Kura の move_drive_file で移す。これは手で片付けるときの予備で、
この PC の Google ドライブ（G:）から動かす。AI は使わない。

取り込み済みの見分け方: Stepwise の提出箱に、同じ元の名前・同じ大きさのファイルが届いている（files.status = ready）。
届いていないもの（取り込み前・対象外の形式）は動かさない。消さない。

使い方: python scripts/move-imported-materials.py [--dry-run]
"""
import json, os, shutil, subprocess, sys

ROOT = r'G:\マイドライブ\Kura\塾'
SRC = os.path.join(ROOT, '受け取り')
DST = os.path.join(ROOT, '取り込み済み')
REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def imported():
    sql = ("select i.originalName name, f.size size from inboxItems i join files f on f.id = i.fileId "
           "where f.status = 'ready' and exists (select 1 from auditLog a where a.action = 'inboxImport' and a.target = f.id)")
    npx = 'npx.cmd' if os.name == 'nt' else 'npx'
    r = subprocess.run([npx, 'wrangler', 'd1', 'execute', 'DB2', '--config', 'cf/wrangler.jsonc', '--remote', '--json', '--command', sql],
                       cwd=REPO, capture_output=True)
    if r.returncode != 0:
        raise SystemExit('Stepwise の取り込みの記録を読めませんでした: ' + r.stderr.decode('utf-8', 'replace')[-300:])
    return {(row['name'], int(row['size'])) for row in json.loads(r.stdout.decode('utf-8'))[0]['results']}


def main():
    dry = '--dry-run' in sys.argv
    if not os.path.isdir(SRC):
        raise SystemExit('受け取りフォルダが見つかりません（Google ドライブが動いていない？）: ' + SRC)
    os.makedirs(DST, exist_ok=True)
    done = imported()
    moved, kept = [], []
    for name in sorted(os.listdir(SRC)):
        p = os.path.join(SRC, name)
        if not os.path.isfile(p):
            continue
        if (name, os.path.getsize(p)) not in done:
            kept.append(name)
            continue
        to = os.path.join(DST, name)
        if os.path.exists(to):  # 同じ名前がもうあれば、後ろに番号を付ける（上書きしない）
            stem, ext = os.path.splitext(name)
            n = 2
            while os.path.exists(os.path.join(DST, f'{stem} ({n}){ext}')):
                n += 1
            to = os.path.join(DST, f'{stem} ({n}){ext}')
        if not dry:
            shutil.move(p, to)
        moved.append(name)
    print(('移す予定' if dry else '移した') + f': {len(moved)} 件' + ''.join('\n  ' + m for m in moved))
    print(f'受け取りに残した: {len(kept)} 件' + ''.join('\n  ' + k for k in kept))


if __name__ == '__main__':
    main()
