import "./support/dom.mjs";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Marker } from "leaflet";

import {
  EditingDisabledError,
  PartiallyEditablePolyline as Editor,
} from "../src/leaflet-partially-editable-polyline.js";
import {
  at,
  contextmenu,
  createMap,
  disposeMap,
  drag,
  editorMarkers,
  eventTypes,
  makePoints,
  markerIndices,
  midpointMarker,
  midpointMarkers,
  pointMarker,
  recordEvents,
} from "./support/helpers.mjs";

describe("startEditing with a vertex index", () => {
  let map;

  beforeEach(() => { map = createMap(); });
  afterEach(() => { disposeMap(map); });

  const options = (editablePointRadius) => ({ editablePointRadius });

  for (const [index, radius, expected] of [
    [0, 2, [0, 1, 2]],
    [2, 0, [2]],
    [4, 1, [3, 4]],
    [2, Infinity, [0, 1, 2, 3, 4]],
  ]) {
    it(`uses index ${index} and radius ${radius} to create the expected handles`, () => {
      const editor = new Editor(makePoints(5)).addTo(map);
      const events = recordEvents(editor);
      assert.equal(editor.startEditing(index, options(radius)), editor);
      assert.deepEqual(editor.getEditablePointRange(), {
        startIndex: expected[0], endIndex: expected.at(-1),
      });
      assert.deepEqual(markerIndices(editor), expected);
      assert.equal(midpointMarkers(editor).length, expected.length - 1);
      assert.deepEqual(eventTypes(events), ["editingstart"]);
      assert.equal(events[0].index, index);
    });
  }

  it("distinguishes duplicate coordinates and supports switching between both center types", () => {
    const editor = new Editor([at(0), at(1), at(0), at(3)], options(0)).addTo(map);
    const events = recordEvents(editor);
    for (const [center, expected] of [[at(0), 0], [2, 2], [0, 0], [at(3), 3]]) {
      assert.equal(editor.startEditing(center), editor);
      assert.deepEqual(markerIndices(editor), [expected]);
      assert.equal(events.at(-1).index, expected);
    }
    assert.deepEqual(eventTypes(events), [
      "editingstart", "editingend", "editingstart", "editingend",
      "editingstart", "editingend", "editingstart",
    ]);
  });

  it("moves, inserts and deletes vertices, then ends and restarts", () => {
    const editor = new Editor(makePoints(5), options(1)).addTo(map);
    const events = recordEvents(editor);
    editor.startEditing(2);
    drag(pointMarker(editor, 2), at(12));
    drag(midpointMarker(editor, 2), at(13));
    assert.deepEqual(editor.getLatLngs(), [at(0), at(1), at(12), at(13), at(3), at(4)]);
    contextmenu(pointMarker(editor, 2));
    assert.deepEqual(editor.getLatLngs(), [at(0), at(1), at(13), at(3), at(4)]);
    const oldHandles = editorMarkers(editor);
    assert.equal(editor.endEditing(), editor);
    assert.ok(oldHandles.every((handle) => !map.hasLayer(handle)));
    assert.equal(editor.getEditablePointRange(), null);

    editor.startEditing(4, options(0));
    assert.deepEqual(markerIndices(editor), [4]);
    assert.deepEqual(events.map(({ type, index }) => [type, index]), [
      ["editingstart", 2], ["pointchange", 2], ["pointinsert", 3],
      ["pointdelete", 2], ["editingend", undefined], ["editingstart", 4],
    ]);
  });

  it("rejects invalid numbers, types and radii before changing active editing", () => {
    const editor = new Editor(makePoints(5), options(1)).addTo(map);
    const events = recordEvents(editor);
    editor.startEditing(at(2));
    const coordinates = editor.getLatLngs();
    const handles = editorMarkers(editor);
    const range = editor.getEditablePointRange();

    for (const value of [-1, 5, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(() => editor.startEditing(value), RangeError);
    }
    for (const value of ["2", true, 2n, new Number(2), [0, 0], { lat: 0, lng: 0 }, null, undefined]) {
      assert.throws(() => editor.startEditing(value), TypeError);
    }
    assert.throws(() => editor.startEditing(3, options(-1)), RangeError);

    assert.equal(editor.getLatLngs(), coordinates);
    assert.deepEqual(coordinates, [at(0), at(1), at(2), at(3), at(4)]);
    assert.deepEqual(editor.getEditablePointRange(), range);
    assert.deepEqual(editorMarkers(editor), handles);
    assert.deepEqual(eventTypes(events), ["editingstart"]);
  });

  it("validates numeric centers on unattached, empty and single-point polylines", () => {
    const editor = new Editor([at(0)]);
    const events = recordEvents(editor);
    assert.equal(editor.startEditing(0), editor);
    assert.throws(() => editor.startEditing(1), RangeError);
    assert.throws(() => editor.startEditing("0"), TypeError);
    assert.throws(() => editor.startEditing(0, options(-1)), RangeError);
    assert.equal(editor.getEditablePointRange(), null);
    assert.deepEqual(events, []);

    editor.addTo(map).startEditing(0);
    assert.deepEqual(markerIndices(editor), [0]);
    assert.equal(events[0].index, 0);
    editor.remove();
    editor.setLatLngs(makePoints(2));
    assert.equal(editor.startEditing(1), editor);
    assert.throws(() => editor.startEditing(2), RangeError);
    assert.deepEqual(eventTypes(events), ["editingstart", "editingend"]);

    const empty = new Editor([]);
    assert.throws(() => empty.startEditing(0), RangeError);
    empty.addTo(map);
    assert.throws(() => empty.startEditing(0), RangeError);
    assert.equal(empty.getEditablePointRange(), null);
  });

  it("keeps disabled editing ahead of numeric validation", () => {
    const editor = new Editor(makePoints(5)).addTo(map).disableEditing();
    const events = recordEvents(editor);
    for (const value of [2, NaN]) {
      assert.throws(() => editor.startEditing(value), EditingDisabledError);
    }
    assert.deepEqual(eventTypes(events), ["editingerror", "editingerror"]);
    assert.deepEqual(editorMarkers(editor), []);
  });

  it("suppresses even invalid numeric starts during generation and notifications", () => {
    const editor = new Editor(makePoints(5), options(0)).addTo(map);
    const events = recordEvents(editor);
    const restart = () => {
      assert.equal(editor.startEditing(NaN), editor);
      assert.equal(editor.startEditing(4), editor);
    };
    map.once("layeradd", ({ layer }) => {
      assert.ok(layer instanceof Marker);
      restart();
    });
    editor.on("editingstart", restart);
    editor.on("editingend", restart);
    editor.startEditing(2).endEditing();
    assert.deepEqual(eventTypes(events), ["editingstart", "editingend"]);
    assert.equal(editor.getEditablePointRange(), null);
    assert.throws(() => editor.startEditing(NaN), RangeError);
    editor.startEditing(4);
    assert.deepEqual(markerIndices(editor), [4]);
  });

  for (const change of ["replace", "remove"]) {
    it(`abandons a numeric center switch when an editingend listener will ${change} the polyline`, () => {
      const editor = new Editor(makePoints(5)).addTo(map);
      const events = recordEvents(editor);
      editor.startEditing(at(2));
      editor.once("editingend", () => {
        if (change === "replace") editor.setLatLngs([at(9)]);
        else editor.remove();
      });
      assert.equal(editor.startEditing(4), editor);
      assert.equal(editor.getEditablePointRange(), null);
      assert.deepEqual(editorMarkers(editor), []);
      assert.deepEqual(eventTypes(events), ["editingstart", "editingend"]);
      if (change === "replace") assert.deepEqual(editor.getLatLngs(), [at(9)]);
      else assert.equal(map.hasLayer(editor), false);
    });
  }
});
