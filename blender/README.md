# Ridgeline Blender files

Open any `.blend` in Blender 5.2 or later. There are six jets. `player` is yours, `leader` is the black one.

The `scripts` folder holds the Python that built them. Each `jet_*.py` builds one jet and `rooms.py` makes the pictures of the rooms and the furniture. The `kit` files hold the shared parts. They were run without opening the Blender window, from inside the game folder with the scripts in a folder called `blender`:

    blender -b --factory-startup -P blender/jet_player.py
