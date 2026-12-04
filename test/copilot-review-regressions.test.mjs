import "./support/dom.mjs";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Canvas, Marker, Polyline, Renderer, SVG } from "leaflet";

import { PartiallyEditablePolyline as Editor } from "../src/leaflet-partially-editable-polyline.js";
import {
  at,
  createMap,
  disposeMap,
  drag,
  eventTypes,
  makePoints,
  midpointMarker,
  pointMarker,
  recordEvents,
} from "./support/helpers.mjs";

// Exercise real Leaflet Canvas layer registration with a jsdom drawing context.
window.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, {
  get: (state, key) => state[key] ?? (() => {}),
});

let markerInit;
Marker.addInitHook(function () {
  markerInit?.(this);
});

describe("editing lifecycle callbacks", () => {
  let map;
  let editor;
  let markers;

  beforeEach(() => {
    map = createMap();
    markers = [];
    map.on("layeradd", ({ layer }) => {
      if (layer instanceof Marker) markers.push(layer);
    });
  });

  afterEach(() => {
    markerInit = undefined;
    map.off("layeradd layerremove");
    editor?.off("editingend");
    disposeMap(map);
  });

  function start(options) {
    editor = new Editor(makePoints(5), { editablePointRadius: 1, ...options }).addTo(map);
    return recordEvents(editor);
  }

  function assertRetired() {
    assert.equal(editor.getEditablePointRange(), null);
    assert.ok(markers.every((marker) => !map.hasLayer(marker) && !marker.getElement()?.isConnected));
    for (const type of ["zoom", "viewreset"]) {
      assert.ok(!(map._events[type] ?? []).some(({ ctx }) => markers.includes(ctx)));
    }
    assert.ok(markers.every((marker) => !marker.listens("dragend")));
  }

  function layersOf(Type) {
    const result = [];
    map.eachLayer((layer) => {
      if (layer instanceof Type && layer !== editor) result.push(layer);
    });
    return result;
  }

  for (const RendererType of [SVG, Canvas]) {
    for (const operation of ["endEditing", "remove", "map.removeLayer"]) {
      it(`${RendererType.name}: notifies once when ${operation} and the host also removes the parent`, () => {
        const events = start({ renderer: new RendererType() });
        let parentRemovals = 0;
        editor.on("remove", () => { parentRemovals += 1; });
        editor.on("editingend", () => {
          assertRetired();
          assert.equal(map.hasLayer(editor), operation === "endEditing");
          assert.equal(editor.startEditing(undefined), editor);
          editor.remove();
        });
        editor.startEditing(at(2));

        if (operation === "map.removeLayer") map.removeLayer(editor);
        else editor[operation]();

        assert.equal(map.hasLayer(editor), false);
        assert.equal(parentRemovals, 1);
        assert.deepEqual(eventTypes(events), ["editingstart", "editingend"]);
        assertRetired();
      });
    }
  }

  it("keeps notification with an active editing operation when its listener removes the parent", () => {
    const events = start();
    editor.startEditing(at(2));
    editor.on("pointdelete", () => {
      editor.remove();
      assert.equal(map.hasLayer(editor), false);
      assert.deepEqual(eventTypes(events), ["editingstart", "pointdelete"]);
    });
    editor.once("editingend", () => {
      assertRetired();
      assert.equal(map.hasLayer(editor), false);
    });
    pointMarker(editor, 2).fire("contextmenu");
    editor.addTo(map).startEditing(at(1)).endEditing().remove();
    assert.deepEqual(eventTypes(events), [
      "editingstart", "pointdelete", "editingend", "editingstart", "editingend",
    ]);
  });

  it("propagates an editingend error after parent deregistration without replay", () => {
    const events = start();
    const error = Error("editingend");
    editor.startEditing(at(2));
    editor.once("editingend", () => {
      assert.equal(map.hasLayer(editor), false);
      assertRetired();
      throw error;
    });
    assert.throws(() => editor.remove(), (caught) => caught === error);
    editor.endEditing();
    editor.addTo(map).startEditing(at(1)).remove();
    assert.deepEqual(eventTypes(events), ["editingstart", "editingend", "editingstart", "editingend"]);
  });

  for (const event of ["layerremove", "remove"]) {
    it(`discards an undelivered parent ending after a host ${event} error and re-add`, () => {
      const events = start();
      const error = Error(event);
      const fail = ({ layer }) => {
        if (event === "layerremove" && layer !== editor) return;
        throw error;
      };
      const source = event === "layerremove" ? map : editor;
      source.on(event, fail);
      let hostRemovals = 0;
      editor.on("remove", () => { hostRemovals += 1; });
      editor.startEditing(at(2));

      assert.throws(() => editor.remove(), (caught) => caught === error);
      assert.equal(map.hasLayer(editor), false);
      assertRetired();
      assert.deepEqual(eventTypes(events), ["editingstart"]);
      source.off(event, fail);

      editor.addTo(map).remove(); // Idle removal must not replay the old editingend.
      assert.deepEqual(eventTypes(events), ["editingstart"]);
      editor.addTo(map).startEditing(at(1)).remove();
      assert.deepEqual(eventTypes(events), ["editingstart", "editingstart", "editingend"]);
      assert.equal(hostRemovals, 2);
    });
  }

  it("can retry owned-layer cleanup after parent removal fails before deregistration", () => {
    const events = start();
    const error = Error("marker cleanup");
    editor.startEditing(at(2));
    map.once("layerremove", () => { throw error; });
    assert.throws(() => editor.remove(), (caught) => caught === error);
    assert.equal(map.hasLayer(editor), true);
    assert.deepEqual(eventTypes(events), ["editingstart"]);
    editor.endEditing();
    assertRetired();
    editor.remove();
    assert.deepEqual(eventTypes(events), ["editingstart", "editingend"]);
  });

  it("blocks only the same editor from restarting during editingstart", () => {
    const events = start({ editablePointRadius: 0 });
    const other = new Editor(makePoints(5), { editablePointRadius: 0 }).addTo(map);
    const observations = [];
    editor.once("editingstart", () => {
      assert.equal(editor.startEditing(at(4)), editor);
      assert.equal(editor.startEditing(undefined), editor);
      other.startEditing(at(3));
    });
    editor.on("editingstart", ({ index }) => observations.push([index, editor.getEditablePointRange()]));
    editor.startEditing(at(1));
    assert.deepEqual(other.getEditablePointRange(), { startIndex: 3, endIndex: 3 });
    editor.startEditing(at(4));
    assert.deepEqual(observations, [
      [1, { startIndex: 1, endIndex: 1 }],
      [4, { startIndex: 4, endIndex: 4 }],
    ]);
    assert.deepEqual(eventTypes(events), ["editingstart", "editingend", "editingstart"]);
  });

  for (const operation of ["endEditing", "setLatLngs"]) {
    it(`finishes ${operation} synchronously inside editingstart`, () => {
      const events = start();
      editor.once("editingstart", () => {
        if (operation === "setLatLngs") editor.setLatLngs([at(4)]);
        else editor.endEditing();
        assertRetired();
        assert.deepEqual(eventTypes(events), ["editingstart", "editingend"]);
        assert.equal(editor.getLatLngs().length, operation === "setLatLngs" ? 1 : 5);
      });
      editor.startEditing(at(2));
    });
  }

  it("restores the start guard even when an editingstart listener throws", () => {
    const events = start();
    const error = Error("editingstart");
    editor.once("editingstart", () => { throw error; });
    assert.throws(() => editor.startEditing(at(2)), (caught) => caught === error);
    assert.notEqual(editor.getEditablePointRange(), null);
    editor.endEditing();
    assertRetired();
    editor.startEditing(at(1));
    assert.deepEqual(eventTypes(events), ["editingstart", "editingend", "editingstart"]);
  });

  for (const kind of ["vertex", "midpoint"]) {
    for (const operation of ["endEditing", "remove"]) {
      it(`does not register a ${kind} cancelled by ${operation} in its init hook`, () => {
        const events = start();
        let cancelled;
        let hostCalls = 0;
        markerInit = (marker) => {
          const icon = kind === "vertex" ? Editor.defaultPointIcon : Editor.defaultNewPointIcon;
          if (marker.options.icon !== icon) return;
          markerInit = undefined;
          cancelled = marker.on("dragend", () => { hostCalls += 1; });
          editor[operation]();
        };

        editor.startEditing(at(2));
        assert.ok(cancelled);
        assert.ok(!markers.includes(cancelled));
        assert.ok(!map.hasLayer(cancelled));
        assertRetired();
        assert.equal(editor._ownedLayers.size, 0);
        cancelled.fire("dragend");
        assert.equal(hostCalls, 1);
        assert.equal(cancelled._events.dragend.length, 1);
        assert.deepEqual(eventTypes(events), ["editingend"]);
        if (operation === "remove") editor.addTo(map);
        editor.startEditing(at(3));
        assert.deepEqual(editor.getEditablePointRange(), { startIndex: 2, endIndex: 4 });
        assert.deepEqual(eventTypes(events), ["editingend", "editingstart"]);
      });
    }
  }

  for (const RendererType of [SVG, Canvas]) {
    for (const mode of ["already present", "custom pane", "explicit renderer"]) {
      it(`${RendererType.name}: maintains drag guides with ${mode}`, () => {
        const renderer = new RendererType();
        map.options.renderer = renderer;
        map.createPane("editor");
        const options = {
          "already present": {},
          "custom pane": { pane: "editor" },
          "explicit renderer": { renderer: new RendererType() },
        };
        const events = start(options[mode]);
        const originalRenderer = map.getRenderer(editor);
        let preparedBeforeAdd = false;
        map.on("layeradd", ({ layer }) => {
          if (layer === renderer) preparedBeforeAdd = layersOf(Polyline).length === 0;
        });
        editor.startEditing(at(2));
        const vertex = pointMarker(editor, 2);
        vertex.fire("dragstart");
        const guides = layersOf(Polyline);
        assert.equal(guides.length, 2);
        assert.ok(guides.every((guide) => map.getRenderer(guide) === renderer));
        if (mode !== "already present") {
          assert.notEqual(originalRenderer, renderer);
          assert.ok(preparedBeforeAdd);
        }
        vertex.setLatLng(at(8)).fire("drag").fire("dragend");
        assert.deepEqual(editor.getLatLngs()[2], at(8));
        drag(midpointMarker(editor, 2), at(9));
        assert.deepEqual(editor.getLatLngs()[3], at(9));
        editor.endEditing();
        assertRetired();
        assert.equal(layersOf(Polyline).length, 0);
        assert.ok(map.hasLayer(renderer) && map.hasLayer(originalRenderer));
        assert.deepEqual(eventTypes(events), ["editingstart", "pointchange", "pointinsert", "editingend"]);
      });
    }

    for (const action of ["endEditing", "remove", "throw"]) {
      it(`${RendererType.name}: never adds a guide when renderer preparation triggers ${action}`, () => {
        const renderer = new RendererType();
        map.options.renderer = renderer;
        const events = start({ renderer: new RendererType() });
        const error = Error("renderer layeradd");
        let additions = 0;
        editor.startEditing(at(2));
        const vertex = pointMarker(editor, 2);
        map.on("layeradd", ({ layer }) => {
          if (layer !== renderer) return;
          assert.ok(layer instanceof Renderer);
          additions += 1;
          if (action === "throw") throw error;
          editor[action]();
        });
        if (action === "throw") {
          assert.throws(() => vertex.fire("dragstart"), (caught) => caught === error);
          assert.deepEqual(eventTypes(events), ["editingstart"]);
        } else {
          vertex.fire("dragstart");
        }
        assert.equal(additions, 1);
        assert.equal(layersOf(Polyline).length, 0);
        editor.endEditing();
        assertRetired();
        assert.ok(map.hasLayer(renderer));
        assert.deepEqual(eventTypes(events), ["editingstart", "editingend"]);
      });
    }
  }
});
