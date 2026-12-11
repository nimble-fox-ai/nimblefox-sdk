extends Node
## Submit a score, read the rank, submit it again, send the ready signal: through the NimbleFox autoload.


func _ready() -> void:
	var r := await NimbleFox.submit_score("best", 4200)
	if not r.ok:
		push_error("refused: %s" % r.code)
		return
	var echo := await NimbleFox.submit_score("echo", int(r.value.rank))
	if echo.ok:
		NimbleFox.loaded()
