class_name NimbleFoxHandle
extends RefCounted
## A JS object of the SDK that has methods, such as a room: call its methods, read its fields, hear its events.
##
##   var room: NimbleFoxHandle = (await NimbleFox.create_room("duel")).value
##   room.listen("event", func(e): print(e.type, e.data))
##   room.request("send", ["move", {"x": 3}])

var id: String
## Its plain fields when it was returned, such as a room's `code`. Read `prop()` for the current value.
var props: Dictionary
var _fox: Node


func _init(fox: Node, handle_id: String, fields: Dictionary) -> void:
	_fox = fox
	id = handle_id
	props = fields


## Calls one of its methods. Await it: `(await room.request("send", ["move", {}])).ok`.
func request(method: String, args: Array = []) -> NimbleFoxResult:
	return await _fox.call_sdk(id, method, args)


## Reads one of its fields or getters now, such as a room's `info` or `me`.
func prop(field: String) -> NimbleFoxResult:
	return await _fox.call_sdk(id, field)


## Hears one of its events: `callback` gets the event's arguments. Returns an id for NimbleFox.unlisten().
func listen(event: String, callback: Callable) -> int:
	return _fox.listen(id, event, callback)


## Lets go of the JS object once the game no longer needs it.
func release() -> void:
	_fox.release(id)
