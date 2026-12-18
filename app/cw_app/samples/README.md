# cw_app samples

Two `check-mask` requests and the replies `cw_app.py` printed for them, for checking the backend
by hand. `check-mask` reads no folder, so these run from anywhere and write nothing.

| Request | Reply | What it shows |
| --- | --- | --- |
| `check-mask-good.request.json` | `check-mask-good.reply.json` | The heart sample's mask: exit 0, no `mask_errors` |
| `check-mask-bad.request.json` | `check-mask-bad.reply.json` | A ragged row and a `#` row: exit 2, one problem per line |

Run one from this folder with a Python 3.12 or later interpreter (`python3.12` below; any
later version does as well) and compare:

```bash
python3.12 ../cw_app.py --action check-mask --request check-mask-bad.request.json
```

The process exits 0 in both cases, because it answered; the mask's verdict is the envelope's
`exit`. The project actions that take a folder (`open-project`, say) need an absolute path, so
they have no sample here: point `open-project` at `../../samples`, the app's sample project
folder, by its absolute path to try one.
