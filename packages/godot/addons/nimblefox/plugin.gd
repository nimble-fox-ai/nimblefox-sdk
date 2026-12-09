@tool
extends EditorPlugin
## Adds the NimbleFox autoload while the plugin is on.

const AUTOLOAD := "NimbleFox"


func _enable_plugin() -> void:
	add_autoload_singleton(AUTOLOAD, "res://addons/nimblefox/nimblefox.gd")


func _disable_plugin() -> void:
	remove_autoload_singleton(AUTOLOAD)
