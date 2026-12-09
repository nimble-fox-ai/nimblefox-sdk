extends Node
## Nimble Fox for Godot web games: the autoload `NimbleFox`.
##
## It loads the Nimble Fox JS SDK into the web page and calls it through JavaScriptBridge, so a Godot game gets what
## an HTML5 game gets: multiplayer rooms, the store, leaderboards, saves, the player, per-game data, achievements
## and the ready signal. Every call is awaited and returns a NimbleFoxResult:
##
##   var r := await NimbleFox.submit_score("best", 4200)
##   if r.ok: print("rank ", r.value.rank)
##   else: print("no board here: ", r.code)
##
## Off the web (the editor, a desktop run) and outside a Nimble Fox page, calls answer UNAVAILABLE, or run locally
## where the JS SDK does (saves in memory), so the game stays playable anywhere.

## The JS SDK's version this addon carries.
const SDK_VERSION := "2.1.0"

var _bridge: JavaScriptObject
var _receiver: JavaScriptObject
var _next_id := 1
var _pending := {}
var _listeners := {}


class _Pending:
	signal done
	var message: Variant = null


func _ready() -> void:
	if not OS.has_feature("web"):
		return
	var source := Marshalls.base64_to_utf8(preload("res://addons/nimblefox/sdk_source.gd").BASE64)
	JavaScriptBridge.eval(source, true)
	_bridge = JavaScriptBridge.get_interface("NimbleFoxBridge")
	if _bridge == null:
		push_warning("Nimble Fox: the SDK didn't load, so every call answers UNAVAILABLE.")
		return
	_receiver = JavaScriptBridge.create_callback(_receive)
	_bridge.attach(_receiver)


## Whether the SDK is loaded: true in a web build. It says nothing about the page: on a page other than Nimble Fox's,
## services answer UNAVAILABLE or run locally.
func available() -> bool:
	return _bridge != null


# ---------- the general call ----------

## Calls `method` of a part of the SDK (`"mp"`, `"room"`, `"leaderboards"`, `"saves"`, `"store"`, …) or of a
## handle's id, with `args`. When `method` names a field rather than a method, the answer is its value.
func call_sdk(target: String, method: String, args: Array = []) -> NimbleFoxResult:
	if _bridge == null:
		return NimbleFoxResult.failure("UNAVAILABLE", "Nimble Fox runs only in a web build.")
	var id := _next_id
	_next_id += 1
	var pending := _Pending.new()
	_pending[id] = pending
	_bridge.request(id, target, method, JSON.stringify(_out(args)))
	if pending.message == null:
		await pending.done
	_pending.erase(id)
	var m: Dictionary = pending.message
	if m.get("ok", false):
		return NimbleFoxResult.success(_in(m.get("value")))
	var e: Dictionary = m.get("error", {})
	return NimbleFoxResult.failure(str(e.get("code", "ERROR")), str(e.get("message", "")), e.get("retryable", false) == true, int(e.get("retryAfterMs", 0)))


## Hears an event of a part of the SDK or a handle: `callback` gets the event's arguments, as many as the event has.
## Events of their own method, such as the store's, are named by it: `listen("store", "onPurchase", …)`.
## Returns an id for unlisten().
func listen(target: String, event: String, callback: Callable) -> int:
	var sub := _next_id
	_next_id += 1
	_listeners[sub] = callback
	if _bridge != null:
		_bridge.listen(sub, target, event)
	return sub


## Stops a listen().
func unlisten(sub: int) -> void:
	_listeners.erase(sub)
	if _bridge != null:
		_bridge.unlisten(sub)


## Lets go of a handle's JS object.
func release(handle_id: String) -> void:
	if _bridge != null:
		_bridge.release(handle_id)


# ---------- common calls ----------

## Tells the page the game's first screen can be played. Call it once the title screen shows.
func loaded() -> void:
	if _bridge != null:
		_bridge.request(0, "", "loaded", "[]")


## Who is playing: {id, name, guest, canSignIn}.
func player_get() -> NimbleFoxResult:
	return await call_sdk("player", "get")


## Opens Nimble Fox's sign-in for a guest. A Nimble Fox page reloads the game once the player has signed in.
func player_sign_in() -> NimbleFoxResult:
	return await call_sdk("player", "signIn")


## The game's save (any JSON value), or null when there is none. Call it once before saves_save().
func saves_load() -> NimbleFoxResult:
	return await call_sdk("saves", "load")


## Saves a JSON value (at most 512 KiB as JSON) in the background. `progress`, higher is further, lets Nimble Fox keep
## the furthest save when two devices meet.
func saves_save(value: Variant, progress := -1.0) -> NimbleFoxResult:
	var args: Array = [value]
	if progress >= 0.0:
		args.append({"progress": progress})
	return await call_sdk("saves", "save", args)


## Sends a score to a board declared in nimblefox.json: {rank, best, isBest}.
func submit_score(board: String, score: float, meta := {}) -> NimbleFoxResult:
	var args: Array = [board, score]
	if not meta.is_empty():
		args.append({"meta": meta})
	return await call_sdk("leaderboards", "submit", args)


## Reads a board: {entries: [{rank, pid, name, score, meta, you}], me}. `scope` is global, around, friends, week or today.
func get_board(board: String, scope := "global", count := 10) -> NimbleFoxResult:
	return await call_sdk("leaderboards", "get", [board, {"scope": scope, "count": count}])


## Unlocks an achievement declared in nimblefox.json: {value, unlocked, new}.
func unlock(achievement: String) -> NimbleFoxResult:
	return await call_sdk("achievements", "unlock", [achievement])


## Who is playing and whether online play is available: the multiplayer session. Call it first.
func mp_init() -> NimbleFoxResult:
	return await call_sdk("mp", "init")


## Makes a room of a mode of multiplayer.json and seats this player as its host. `value` is the room's handle.
func create_room(mode: String, options := {}) -> NimbleFoxResult:
	var o := options.duplicate()
	o["mode"] = mode
	return await call_sdk("mp", "createRoom", [o])


## Joins the room of a code. `value` is the room's handle.
func join_room(code: String) -> NimbleFoxResult:
	return await call_sdk("mp", "joinRoom", [code])


## Seats this player in an open room of the mode, or opens one. `value` is the room's handle.
func quick_play(mode: String, where := {}) -> NimbleFoxResult:
	var o := {"mode": mode}
	if not where.is_empty():
		o["where"] = where
	return await call_sdk("mp", "quickPlay", [o])


## The store's items for this player: {canBuy, products, coins?}.
func store_products() -> NimbleFoxResult:
	return await call_sdk("store", "products")


## Opens Nimble Fox's checkout for an item: {status: paid | waiting | cancelled}. Give items in onPurchase.
func store_buy(product: String) -> NimbleFoxResult:
	return await call_sdk("store", "buy", [product])


## Confirms an order once its item is given.
func store_confirm(order: String) -> NimbleFoxResult:
	return await call_sdk("store", "confirm", [order])


# ---------- the bridge ----------

func _receive(args: Array) -> void:
	var message: Variant = JSON.parse_string(str(args[0]))
	if typeof(message) != TYPE_DICTIONARY:
		return
	if message.has("id"):
		var pending: _Pending = _pending.get(int(message["id"]))
		if pending != null:
			pending.message = message
			pending.done.emit()
	elif message.has("sub"):
		var callback: Callable = _listeners.get(int(message["sub"]), Callable())
		if message.has("error"):
			push_warning("Nimble Fox: can't listen: %s" % [message["error"].get("message", "")])
		elif callback.is_valid():
			callback.callv(_in(message.get("args", [])))


func _out(v: Variant) -> Variant:
	match typeof(v):
		TYPE_ARRAY:
			return v.map(_out)
		TYPE_DICTIONARY:
			var d := {}
			for k in v:
				d[str(k)] = _out(v[k])
			return d
		TYPE_PACKED_BYTE_ARRAY:
			return {"$bytes": Marshalls.raw_to_base64(v)}
		TYPE_OBJECT:
			if v is NimbleFoxHandle:
				return {"$handle": v.id}
			return null
	return v


func _in(v: Variant) -> Variant:
	match typeof(v):
		TYPE_ARRAY:
			return v.map(_in)
		TYPE_DICTIONARY:
			if v.size() == 1 and v.has("$bytes"):
				return Marshalls.base64_to_raw(v["$bytes"])
			if v.has("$handle"):
				return NimbleFoxHandle.new(self, v["$handle"], _in(v.get("props", {})))
			var d := {}
			for k in v:
				d[k] = _in(v[k])
			return d
	return v
