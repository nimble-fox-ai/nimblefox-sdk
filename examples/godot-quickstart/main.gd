extends VBoxContainer
## A room anyone can join with a code, a "best" leaderboard and a save, through the NimbleFox autoload.

var _log := Label.new()
var _room: NimbleFoxHandle
var _taps := 0


func _ready() -> void:
	_log.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_log.size_flags_vertical = Control.SIZE_EXPAND_FILL
	_button("Quick play", _quick_play)
	_button("Wave to the room", _wave)
	_button("Tap (+1, saved)", _tap)
	_button("Send my taps to the board", _submit)
	add_child(_log)

	var save := await NimbleFox.saves_load()
	if save.ok and save.value is Dictionary:
		_taps = int(save.value.get("taps", 0))
	var who := await NimbleFox.player_get()
	_say("Hello, %s. Taps saved: %d" % [who.value.name if who.ok else "player", _taps])
	NimbleFox.loaded()


func _quick_play() -> void:
	var session := await NimbleFox.mp_init()
	if not session.ok:
		_say("No rooms here: %s" % session.code)
		return
	var joined := await NimbleFox.quick_play("play")
	if not joined.ok:
		_say("Couldn't join: %s" % joined.code)
		return
	_room = joined.value
	_room.listen("ready", func(info): _say("In room %s" % info.get("code", "")))
	_room.listen("join", func(player): _say("%s joined" % player.get("name", "someone")))
	_room.listen("event", func(e): _say("%s: %s" % [e.get("from", "?"), e.get("type", "")]))


func _wave() -> void:
	if _room == null:
		_say("Join a room first.")
		return
	var sent := await _room.request("send", ["wave", {"at": Time.get_unix_time_from_system()}])
	if not sent.ok:
		_say("Not sent: %s" % sent.code)


func _tap() -> void:
	_taps += 1
	NimbleFox.saves_save({"taps": _taps}, _taps)
	_say("Taps: %d" % _taps)


func _submit() -> void:
	var r := await NimbleFox.submit_score("best", _taps)
	if r.ok:
		_say("Rank %d, best %d" % [r.value.rank, r.value.best])
	else:
		_say("Board: %s" % r.code)


func _button(text: String, pressed: Callable) -> void:
	var b := Button.new()
	b.text = text
	b.pressed.connect(pressed)
	add_child(b)


func _say(line: String) -> void:
	_log.text = line + "\n" + _log.text
