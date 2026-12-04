# leaflet-partially-editable-polyline

Edit a local portion of a large polyline in Leaflet 2. `PartiallyEditablePolyline` extends Leaflet's `Polyline` and creates editing markers around the selected vertex.

[Live demos](https://hiroaki.github.io/leaflet-partially-editable-polyline/index.html) show a 10,000-point polyline, synchronization with application data, undo and redo, and multiple editable polylines.

The project is in early development, and its public API may evolve.

## Features

- Move existing vertices, drag midpoint markers to insert new vertices, and right-click existing vertices to delete them.
- Start editing near a map coordinate or at a zero-based vertex index.
- Use editing events to synchronize application data. The application owns metadata, persistence, and undo and redo.

## Requirements

Use Leaflet 2 and a modern browser that supports ES modules and [Leaflet's browser requirements](https://github.com/Leaflet/Leaflet). Development and demos use Leaflet `2.0.0-beta.6`. The npm peer dependency is `^2.0.0-beta.3`. The regression suite covers beta.3, beta.4, and beta.6.

The plugin imports the bare module specifier `"leaflet"`. Resolve it with a bundler or an import map, and use the same Leaflet module instance in the application and plugin. This matters when passing a Leaflet `LatLng` to `startEditing()`.

## Installation

### From npm

Install the plugin with an explicit Leaflet 2 version:

```sh
npm install leaflet-partially-editable-polyline leaflet@2.0.0-beta.6
```

Import the plugin and the stylesheets through your bundler:

```js
import { PartiallyEditablePolyline } from "leaflet-partially-editable-polyline";
import "leaflet/dist/leaflet.css";
import "leaflet-partially-editable-polyline/css";
```

The package distributes its ESM source directly.

### From the source files

With Leaflet resolved by your bundler or an import map, import the module from a source checkout:

```js
import { PartiallyEditablePolyline } from "./src/leaflet-partially-editable-polyline.js";
```

Load the accompanying `src/leaflet-partially-editable-polyline.css` so the default editing markers are visible.

### Without a bundler

Add this import map before loading your application's module script. Link the Leaflet and plugin stylesheets, and use the source import shown above. Adjust the plugin path to where you serve its source files.

```html
<script type="importmap">
  {
    "imports": {
      "leaflet": "https://unpkg.com/leaflet@2.0.0-beta.6/dist/leaflet.js"
    }
  }
</script>
<link rel="stylesheet" href="https://unpkg.com/leaflet@2.0.0-beta.6/dist/leaflet.css">
<link rel="stylesheet" href="./src/leaflet-partially-editable-polyline.css">
```

## Usage

### Creating the polyline

With the imports and styles above, run this code after giving the `<div id="map"></div>` element a height (for example, `400px`). The example displays the editable line on a map without a basemap.

```js
import { Map } from "leaflet";

const map = new Map("map").setView([35.01, 135.01], 14);
const editor = new PartiallyEditablePolyline(
  [[35, 135], [35.01, 135.01], [35.02, 135.02]],
  { editablePointRadius: 1 },
).addTo(map);

editor.on("click", ({ latlng }) => {
  editor.startEditing(latlng);
});

map.on("click", () => {
  editor.endEditing();
});
```

Click the line to start editing, drag a vertex or midpoint marker, or right-click a vertex marker to delete it. Click the map away from the line and markers to end editing. To start editing from application code, pass a coordinate as above or call `editor.startEditing(1)` to center the session on the second vertex.

## API Reference

For detailed documentation of methods, options, events, editing behavior, and limitations, see the [API Reference](docs/API.md).

The API reference is also included in the npm package as `docs/API.md` and is available [on GitHub](https://github.com/hiroaki/leaflet-partially-editable-polyline/blob/HEAD/docs/API.md).

## Acknowledgements

This project was inspired by and developed with reference to [Leaflet.js Editable Polylines plugin](https://github.com/tkrajina/leaflet-editable-polyline) by tkrajina.

If you are using Leaflet v1, that plugin may be a suitable alternative. This project is specifically designed for Leaflet v2.

## License

This project is released under the **Zero-Clause BSD License (0BSD)**.

See [LICENSE](LICENSE) for the full license text.
