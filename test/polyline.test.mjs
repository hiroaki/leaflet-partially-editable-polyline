import "./support/dom.mjs";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import { LatLng, Marker, Polyline } from "leaflet";

import {
  EditingDisabledError,
  PartiallyEditablePolyline,
} from "../src/leaflet-partially-editable-polyline.js";

import {
  at,
  contextmenu,
  createMap,
  disposeMap,
  drag,
  editorMarkers,
  eventTypes,
  layerCount,
  makePoints,
  markerIndices,
  midpointMarker,
  midpointMarkers,
  pointMarker,
  recordEvents,
} from "./support/helpers.mjs";

const range = (from, to) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe("PartiallyEditablePolyline", () => {
  let map;

  beforeEach(() => {
    map = createMap();
  });

  afterEach(() => {
    disposeMap(map);
  });

  function createEditor(count = 30, options = { editablePointRadius: 5 }) {
    return new PartiallyEditablePolyline(makePoints(count), options).addTo(map);
  }

  describe("handlePane", () => {
    function handles() {
      const markers = [];
      map.eachLayer((layer) => {
        if (layer instanceof Marker) markers.push(layer);
      });
      return markers;
    }

    function assertHandlePane(name, pointCount = 11, midpointCount = 10) {
      const markers = handles();
      assert.equal(markers.length, pointCount + midpointCount);
      for (const [className, count] of [
        ["leaflet-partially-editable-polyline-point", pointCount],
        ["leaflet-partially-editable-polyline-new-point", midpointCount],
      ]) {
        const elements = markers.map((marker) => marker.getElement())
          .filter((element) => element.classList.contains(className));
        assert.equal(elements.length, count);
        for (const element of elements) {
          assert.equal(element.parentElement, map.getPane(name));
        }
      }
      assert.ok(markers.every((marker) => marker.options.pane === name));
    }

    for (const options of [{}, { handlePane: undefined }]) {
      it(`keeps markerPane when handlePane is ${"handlePane" in options ? "undefined" : "omitted"}`, () => {
        map.createPane("editable-lines");
        const editor = createEditor(30, {
          editablePointRadius: 5, pane: "editable-lines", ...options,
        });
        editor.startEditing(at(10));
        assertHandlePane("markerPane");
        assert.equal(editor.getPane(), map.getPane("editable-lines"));
        assert.ok(map.getPane("editable-lines").contains(editor.getElement()));
      });
    }

    it("uses the custom pane for both handle types independently of the polyline", () => {
      map.createPane("editable-lines");
      const pane = map.createPane("editable-handles");
      pane.style.zIndex = "650";
      const paneNames = Object.keys(map.getPanes());
      const editor = createEditor(30, {
        editablePointRadius: 5, pane: "editable-lines", handlePane: "editable-handles",
      });
      editor.startEditing(at(10));
      assertHandlePane("editable-handles");
      assert.equal(editor.getPane(), map.getPane("editable-lines"));
      assert.ok(map.getPane("editable-lines").contains(editor.getElement()));
      assert.deepEqual(Object.keys(map.getPanes()), paneNames);
      assert.equal(pane.style.zIndex, "650");
    });

    it("preserves placement and interactions after moves, insertions and deletions", () => {
      map.createPane("editable-handles");
      const editor = createEditor(30, {
        editablePointRadius: 5, handlePane: "editable-handles",
      });
      const events = recordEvents(editor);
      editor.startEditing(at(10));
      const originalHandles = handles();
      pointMarker(editor, 10).getElement().dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
      drag(pointMarker(editor, 10), new LatLng(36, 140));
      assertHandlePane("editable-handles");
      assert.ok(originalHandles.every((marker) => !map.hasLayer(marker)));
      assert.deepEqual(editor.getLatLngs()[10], new LatLng(36, 140));
      drag(midpointMarker(editor, 10), new LatLng(35.7, 139.8));
      assertHandlePane("editable-handles");
      assert.equal(editor.getLatLngs().length, 31);
      assert.deepEqual(editor.getLatLngs()[11], new LatLng(35.7, 139.8));
      contextmenu(pointMarker(editor, 11));
      assertHandlePane("editable-handles");
      assert.equal(editor.getLatLngs().length, 30);
      assert.deepEqual(eventTypes(events), [
        "editingstart", "pointclick", "pointchange", "pointinsert", "pointdelete",
      ]);
    });

    it("cleans up and retains the pane across editing and layer lifecycle changes", () => {
      map.createPane("editable-handles");
      const editor = createEditor(30, {
        editablePointRadius: 5, handlePane: "editable-handles",
      });
      const baseline = layerCount(map);
      const events = recordEvents(editor);
      editor.startEditing(at(10));
      assertHandlePane("editable-handles");
      editor.endEditing();
      assert.equal(handles().length, 0);
      assert.equal(layerCount(map), baseline);
      editor.startEditing(at(10));
      editor.disableEditing();
      assert.equal(handles().length, 0);
      editor.enableEditing();
      editor.startEditing(at(10));
      assertHandlePane("editable-handles");
      map.removeLayer(editor);
      assert.equal(handles().length, 0);
      editor.addTo(map);
      editor.startEditing(at(10));
      assertHandlePane("editable-handles");
      editor.setLatLngs(makePoints(30));
      assert.equal(handles().length, 0);
      editor.startEditing(at(10));
      assertHandlePane("editable-handles");
      assert.deepEqual(eventTypes(events), [
        "editingstart", "editingend", "editingstart", "editingend",
        "editingstart", "editingend", "editingstart", "editingend", "editingstart",
      ]);
    });
  });

  describe("geometry", () => {
    it("accepts mixed flat coordinate formats in the constructor", () => {
      const points = [
        [1, 2, 10],
        { lat: 4, lng: 5, alt: 20 },
        new LatLng(7, 8, 9),
      ];
      const editor = new PartiallyEditablePolyline(points);

      assert.deepEqual(
        editor.getLatLngs(),
        [new LatLng(1, 2), new LatLng(4, 5), new LatLng(7, 8)],
      );
    });

    it("discards alt passed to the constructor", () => {
      const points = [
        [1, 2, 10],
        [3, 4, 10],
      ];
      const polyline = new Polyline(points);
      const editor = new PartiallyEditablePolyline(points);

      assert.deepEqual(
        polyline.getLatLngs().map((latlng) => latlng.alt),
        [10, 10],
      );
      assert.equal(editor.getLatLngs().length, 2);
      assert.ok(editor.getLatLngs().every((latlng) => latlng.alt === undefined));
      assert.deepEqual(
        editor.getLatLngs().map((latlng) => [latlng.lat, latlng.lng]),
        [[1, 2], [3, 4]],
      );
    });

    it("accepts arrays, objects and LatLngs in setLatLngs() and discards alt", () => {
      const editor = createEditor();
      const polyline = new Polyline(makePoints(3));
      const points = [
        [1, 2, 10],
        { lat: 4, lng: 5, alt: 20 },
        new LatLng(7, 8, 9),
      ];

      editor.setLatLngs(points);
      polyline.setLatLngs(points);

      const latlngs = editor.getLatLngs();

      assert.deepEqual(
        polyline.getLatLngs().map((latlng) => latlng.alt),
        [10, 20, 9],
      );
      assert.deepEqual(
        latlngs.map((latlng) => [latlng.lat, latlng.lng]),
        [[1, 2], [4, 5], [7, 8]],
      );
      assert.ok(latlngs.every((latlng) => latlng.alt === undefined));
    });

    it("matches Leaflet validation for invalid altitudes in the constructor", () => {
      const points = [[1, 2, "not-an-altitude"]];
      let polylineErrorMessage;

      assert.throws(
        () => new Polyline(points),
        (error) => {
          polylineErrorMessage = error.message;
          return error.message.includes("Invalid LatLng altitude");
        },
      );
      assert.throws(
        () => new PartiallyEditablePolyline(points),
        (error) => error.message === polylineErrorMessage,
      );
    });

    it("matches Leaflet validation for invalid altitudes in setLatLngs()", () => {
      const invalidPoints = [[1, 2, "not-an-altitude"]];
      const polyline = new Polyline(makePoints(30));
      const editor = createEditor();
      let polylineErrorMessage;

      assert.throws(
        () => polyline.setLatLngs(invalidPoints),
        (error) => {
          polylineErrorMessage = error.message;
          return error.message.includes("Invalid LatLng altitude");
        },
      );
      assert.throws(
        () => editor.setLatLngs(invalidPoints),
        (error) => error.message === polylineErrorMessage,
      );
    });

    it("throws for nested coordinate arrays", () => {
      for (const nested of [
        [[[1, 2], [3, 4]]],
        [[{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }]],
        [[new LatLng(1, 2), new LatLng(3, 4)]],
        [[]],
      ]) {
        assert.throws(
          () => new PartiallyEditablePolyline(nested),
          /Nested coordinate arrays are not supported/,
        );
      }
    });

    it("allows empty coordinate collections", () => {
      const editor = createEditor();

      assert.deepEqual(new PartiallyEditablePolyline([]).getLatLngs(), []);
      assert.equal(editor.setLatLngs([]), editor);
      assert.deepEqual(editor.getLatLngs(), []);
    });

    it("delegates malformed coordinate values to Leaflet", () => {
      for (const points of [
        [[null, 2]],
        [[undefined, 2]],
        [[{}, 2]],
        [[1, 2], [[3, 4], [5, 6]]],
      ]) {
        let expectedError;

        assert.throws(
          () => new Polyline(points),
          (error) => {
            expectedError = error;
            return true;
          },
        );
        assert.throws(
          () => new PartiallyEditablePolyline(points),
          (error) =>
            error.constructor === expectedError.constructor &&
            error.message === expectedError.message,
        );

        const polyline = new Polyline(makePoints(2));
        const editor = createEditor(2);
        expectedError = undefined;

        assert.throws(
          () => polyline.setLatLngs(points),
          (error) => {
            expectedError = error;
            return true;
          },
        );
        assert.throws(
          () => editor.setLatLngs(points),
          (error) =>
            error.constructor === expectedError.constructor &&
            error.message === expectedError.message,
        );
      }
    });

    it("rejects invalid setLatLngs() without changing an active editing session", () => {
      const editor = createEditor();
      const events = recordEvents(editor);

      editor.startEditing(at(10));
      const geometry = editor.getLatLngs().map(({ lat, lng }) => [lat, lng]);
      const bounds = editor.getBounds();
      const southWest = bounds.getSouthWest();
      const northEast = bounds.getNorthEast();
      const indices = markerIndices(editor);
      const marker = pointMarker(editor, 10);
      const midpoint = midpointMarker(editor, 10);
      const editableRange = editor.getEditablePointRange();
      const records = editor._pointRecords;
      const recordSnapshot = records.map((record) => ({
        ...record,
        latlng: new LatLng(record.latlng),
      }));
      const pointMarkers = indices.map((index) => pointMarker(editor, index));
      const midpointMarkers = indices.slice(0, -1).map((index) => midpointMarker(editor, index));

      for (const [points, error] of [
        [[[[1, 2], [3, 4]]], /Nested coordinate arrays are not supported/],
        [[[{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }]], /Nested coordinate arrays are not supported/],
        [[[new LatLng(1, 2), new LatLng(3, 4)]], /Nested coordinate arrays are not supported/],
        [[[]], /Nested coordinate arrays are not supported/],
        [[[1, 2], [[3, 4], [5, 6]]], /Invalid LatLng/],
        [[[1, 2, "not-an-altitude"]], /Invalid LatLng altitude/],
      ]) {
        assert.throws(() => editor.setLatLngs(points), error);

        assert.deepEqual(
          editor.getLatLngs().map(({ lat, lng }) => [lat, lng]),
          geometry,
        );
        assert.deepEqual(editor.getBounds().getSouthWest(), southWest);
        assert.deepEqual(editor.getBounds().getNorthEast(), northEast);
        assert.equal(editor._pointRecords, records);
        assert.deepEqual(editor._pointRecords, recordSnapshot);
        assert.deepEqual(markerIndices(editor), indices);
        assert.deepEqual(indices.map((index) => pointMarker(editor, index)), pointMarkers);
        assert.deepEqual(
          indices.slice(0, -1).map((index) => midpointMarker(editor, index)),
          midpointMarkers,
        );
        assert.ok([...pointMarkers, ...midpointMarkers].every((handle) => map.hasLayer(handle)));
        assert.equal(pointMarker(editor, 10), marker);
        assert.ok(map.hasLayer(marker));
        assert.equal(midpointMarker(editor, 10), midpoint);
        assert.ok(map.hasLayer(midpoint));
        assert.deepEqual(editor.getEditablePointRange(), editableRange);
        assert.deepEqual(eventTypes(events), ["editingstart"]);
      }
    });

    it("applies the geometry with a single Polyline.setLatLngs() call", (t) => {
      // Internal regression guard, not public behavior: every call converts
      // all points, updates the bounds and, on a map, redraws the whole path.
      // t.mock restores the method when the test ends.
      const setter = t.mock.method(Polyline.prototype, "setLatLngs");

      new PartiallyEditablePolyline(makePoints(3));
      assert.equal(setter.mock.callCount(), 0);

      const editor = createEditor();
      editor.startEditing(at(10));
      setter.mock.resetCalls();
      editor.setLatLngs(makePoints(5));
      assert.equal(setter.mock.callCount(), 1);

      setter.mock.resetCalls();
      for (const rejected of [
        [[[1, 2], [3, 4]]],
        [[null, 2]],
        [[1, 2, "not-an-altitude"]],
      ]) {
        assert.throws(() => editor.setLatLngs(rejected));
      }
      assert.equal(setter.mock.callCount(), 0);
    });

    for (const { name, make, mutate } of [
      {
        name: "LatLng instances",
        make: () => [new LatLng(1, 2, 10), new LatLng(3, 4, 20)],
        mutate: (input) => { input[0].lat = 50; },
      },
      {
        name: "coordinate objects",
        make: () => [{ lat: 1, lng: 2, alt: 10 }, { lat: 3, lng: 4, alt: 20 }],
        mutate: (input) => { input[0].lat = 50; },
      },
      {
        name: "coordinate arrays",
        make: () => [[1, 2, 10], [3, 4, 20]],
        mutate: (input) => { input[0][0] = 50; },
      },
    ]) {
      it(`neither modifies nor shares ${name} with alt`, () => {
        for (const create of [
          (input) => new PartiallyEditablePolyline(input).addTo(map),
          (input) => createEditor(2).setLatLngs(input),
        ]) {
          const input = make();
          const snapshot = JSON.stringify(input);
          const editor = create(input);
          const geometry = editor.getLatLngs();

          assert.equal(JSON.stringify(input), snapshot);
          assert.deepEqual(
            geometry.map(({ lat, lng }) => [lat, lng]),
            [[1, 2], [3, 4]],
          );
          assert.ok(geometry.every((latlng) => latlng.alt === undefined));
          geometry.forEach((latlng, i) => assert.notEqual(latlng, input[i]));

          assert.equal(editor._pointRecords.length, 2);
          editor._pointRecords.forEach((record, i) => {
            assert.notEqual(record.latlng, geometry[i]);
          });

          // Later changes to the caller's data must not reach the editor.
          mutate(input);
          assert.equal(editor.getLatLngs()[0].lat, 1);
          assert.equal(editor._pointRecords[0].latlng.lat, 1);
        }
      });
    }

    it("does not support addLatLng()", () => {
      const editor = createEditor();

      assert.throws(() => editor.addLatLng([1, 2]), /setLatLngs/);
      assert.equal(editor.getLatLngs().length, 30);
    });

    it("keeps its editing state independent of the objects returned by getLatLngs()", () => {
      const editor = createEditor();
      const original = editor.getLatLngs()[0].lat;

      editor.startEditing(at(10));

      // Commit once, so that the geometry has been rebuilt from the records.
      drag(pointMarker(editor, 10), new LatLng(36, 140));

      editor.getLatLngs()[0].lat = 0;
      assert.equal(editor._pointRecords[0].latlng.lat, original);

      // The next commit restores the geometry from the editor's own records.
      drag(pointMarker(editor, 10), new LatLng(36.1, 140.1));
      assert.equal(editor.getLatLngs()[0].lat, original);
    });

    it("never reports alt, even if a dragged marker carries one", () => {
      const editor = new PartiallyEditablePolyline(makePoints(30, { alt: 7 }), {
        editablePointRadius: 5,
      }).addTo(map);
      const events = recordEvents(editor);

      editor.startEditing(at(10));
      drag(pointMarker(editor, 10), new LatLng(36, 140, 99));
      drag(midpointMarker(editor, 10), new LatLng(35.7, 139.8, 99));

      assert.ok(editor.getLatLngs().every((latlng) => latlng.alt === undefined));

      for (const event of events.filter((e) => e.latlng)) {
        assert.equal(event.latlng.alt, undefined);
        assert.equal(event.previousLatLng?.alt, undefined);
      }
    });
  });

  describe("startEditing()", () => {
    it("selects the point nearest to the given LatLng", () => {
      const editor = createEditor();
      const events = recordEvents(editor);

      editor.startEditing(new LatLng(at(10).lat + 0.0001, at(10).lng));

      assert.deepEqual(eventTypes(events), ["editingstart"]);
      assert.equal(events[0].index, 10);
    });

    it("creates markers only around the selected point", () => {
      const editor = createEditor();

      editor.startEditing(at(10));
      assert.equal(markerIndices(editor).length, 11);
      assert.equal(midpointMarkers(editor).length, 10);

      editor.startEditing(at(0));
      assert.equal(markerIndices(editor).length, 6);
      assert.equal(midpointMarkers(editor).length, 5);

      editor.startEditing(at(29));
      assert.equal(markerIndices(editor).length, 6);
      assert.equal(midpointMarkers(editor).length, 5);
    });

    it("does nothing when the polyline is not on a map", () => {
      const editor = new PartiallyEditablePolyline(makePoints(5));
      const events = recordEvents(editor);

      editor.startEditing(at(1));

      assert.deepEqual(events, []);
    });

    it("ends the current session first", () => {
      const editor = createEditor();
      const events = recordEvents(editor);

      editor.startEditing(at(10));
      editor.startEditing(at(15));

      assert.deepEqual(eventTypes(events), [
        "editingstart",
        "editingend",
        "editingstart",
      ]);
    });

    it("throws a TypeError, without editingerror, for a non-LatLng argument", () => {
      const editor = createEditor();
      const events = recordEvents(editor);

      assert.throws(() => editor.startEditing({ lat: 1, lng: 2 }), TypeError);
      assert.deepEqual(events, []);
    });
  });

  describe("editablePointRadius", () => {
    it("uses the constructor's value by default", () => {
      const editor = createEditor();

      editor.startEditing(at(10));

      assert.deepEqual(markerIndices(editor), range(5, 15));
    });

    it("can be overridden for a single session", () => {
      const editor = createEditor();

      editor.startEditing(at(10), { editablePointRadius: 2 });
      assert.deepEqual(markerIndices(editor), range(8, 12));

      // The next session goes back to the constructor's value.
      editor.startEditing(at(10));
      assert.deepEqual(markerIndices(editor), range(5, 15));
    });

    it("with 0 gives a single marker and no midpoint markers", () => {
      const editor = createEditor();

      editor.startEditing(at(10), { editablePointRadius: 0 });

      assert.equal(markerIndices(editor).length, 1);
      assert.equal(midpointMarkers(editor).length, 0);
    });

    it("with Infinity covers every point", () => {
      const editor = createEditor();

      editor.startEditing(at(10), { editablePointRadius: Infinity });

      assert.equal(markerIndices(editor).length, 30);
      assert.equal(midpointMarkers(editor).length, 29);
    });

    it("throws a RangeError for invalid values", () => {
      const editor = createEditor();

      for (const value of [1.5, -1, NaN, "5", {}]) {
        assert.throws(
          () => editor.startEditing(at(3), { editablePointRadius: value }),
          RangeError,
          `value: ${String(value)}`,
        );
      }
    });

    it("leaves the current session untouched when a value is rejected", () => {
      const editor = createEditor();
      const events = recordEvents(editor);

      editor.startEditing(at(10));

      assert.throws(
        () => editor.startEditing(at(3), { editablePointRadius: -1 }),
        RangeError,
      );

      assert.deepEqual(markerIndices(editor), range(5, 15));
      assert.deepEqual(eventTypes(events), ["editingstart"]);
    });

    it("reports an invalid constructor value at startEditing()", () => {
      const editor = new PartiallyEditablePolyline(makePoints(5), {
        editablePointRadius: 1.5,
      }).addTo(map);

      assert.throws(() => editor.startEditing(at(1)), RangeError);
    });
  });

  describe("getEditablePointRange()", () => {
    it("returns null before and after editing", () => {
      const editor = createEditor();

      assert.equal(editor.getEditablePointRange(), null);

      editor.startEditing(at(10));
      editor.endEditing();

      assert.equal(editor.getEditablePointRange(), null);
    });

    it("returns the inclusive range selected for editing", () => {
      const editor = createEditor();

      editor.startEditing(at(10));

      assert.deepEqual(editor.getEditablePointRange(), {
        startIndex: 5,
        endIndex: 15,
      });
    });

    it("truncates the range at the beginning and end", () => {
      const editor = createEditor();

      editor.startEditing(at(0));
      assert.deepEqual(editor.getEditablePointRange(), {
        startIndex: 0,
        endIndex: 5,
      });

      editor.startEditing(at(29));
      assert.deepEqual(editor.getEditablePointRange(), {
        startIndex: 24,
        endIndex: 29,
      });
    });

    it("supports zero, oversized, and infinite radii", () => {
      const editor = createEditor(4);

      editor.startEditing(at(2), { editablePointRadius: 0 });
      assert.deepEqual(editor.getEditablePointRange(), {
        startIndex: 2,
        endIndex: 2,
      });

      editor.startEditing(at(2), { editablePointRadius: 100 });
      assert.deepEqual(editor.getEditablePointRange(), {
        startIndex: 0,
        endIndex: 3,
      });

      editor.startEditing(at(2), { editablePointRadius: Infinity });
      assert.deepEqual(editor.getEditablePointRange(), {
        startIndex: 0,
        endIndex: 3,
      });
    });

    it("returns a fresh value that cannot mutate editor state", () => {
      const editor = createEditor();

      editor.startEditing(at(10));
      const returnedRange = editor.getEditablePointRange();
      returnedRange.startIndex = 0;
      returnedRange.endIndex = 29;

      assert.deepEqual(editor.getEditablePointRange(), {
        startIndex: 5,
        endIndex: 15,
      });
    });

    it("is current in editingstart, pointinsert, and pointdelete handlers", () => {
      const editor = createEditor();
      const ranges = {};

      for (const type of ["editingstart", "pointinsert", "pointdelete"]) {
        editor.on(type, () => {
          ranges[type] = editor.getEditablePointRange();
        });
      }

      editor.startEditing(at(10));
      drag(midpointMarker(editor, 10), new LatLng(35.7, 139.8));
      contextmenu(pointMarker(editor, 16));

      assert.deepEqual(ranges, {
        editingstart: { startIndex: 5, endIndex: 15 },
        pointinsert: { startIndex: 6, endIndex: 16 },
        pointdelete: { startIndex: 11, endIndex: 21 },
      });
    });

    it("moves the window when deletion selects a replacement point", () => {
      const editor = createEditor();

      editor.startEditing(at(29));
      contextmenu(pointMarker(editor, 29));

      assert.deepEqual(editor.getEditablePointRange(), {
        startIndex: 23,
        endIndex: 28,
      });
      assert.deepEqual(markerIndices(editor), range(23, 28));
    });

    it("returns null in pointdelete when the final point was removed", () => {
      const editor = createEditor(1);
      let rangeSeenInHandler;

      editor.on("pointdelete", () => {
        rangeSeenInHandler = editor.getEditablePointRange();
      });

      editor.startEditing(at(0));
      contextmenu(pointMarker(editor, 0));

      assert.equal(rangeSeenInHandler, null);
      assert.equal(editor.getEditablePointRange(), null);
    });
  });

  describe("editing operations", () => {
    // jsdom exercises Leaflet's SVG DOM target routing here. Canvas hit testing
    // and pointer-driven dragging require a real browser.
    for (const [name, options] of [
      ["omitted", {}],
      ["true", { bubblingMouseEvents: true }],
      ["false", { bubblingMouseEvents: false }],
      ["null", { bubblingMouseEvents: null }],
    ]) {
      it(`does not bubble SVG DOM clicks when bubblingMouseEvents is ${name}`, () => {
        const editor = createEditor(30, options);
        const events = recordEvents(editor);
        const click = new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
        });
        let editorClicks = 0;
        let mapClicks = 0;

        editor.on("click", (event) => {
          editorClicks += 1;
          assert.equal(event.originalEvent, click);
          assert.ok(event.latlng instanceof LatLng);
          editor.startEditing(event.latlng);
        });
        map.on("click", () => {
          mapClicks += 1;
          editor.endEditing();
        });

        const path = editor.getElement();
        assert.equal(path.tagName.toLowerCase(), "path");
        path.dispatchEvent(click);

        assert.equal(editorClicks, 1);
        assert.equal(mapClicks, 0);
        assert.deepEqual(eventTypes(events), ["editingstart"]);
        assert.notEqual(editor.getEditablePointRange(), null);

        // A background click must still reach the map and end editing.
        map.getContainer().dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true }),
        );
        assert.equal(mapClicks, 1);
        assert.deepEqual(eventTypes(events), ["editingstart", "editingend"]);
        assert.equal(editor.getEditablePointRange(), null);
      });
    }

    it("does not treat clicks on editor markers as map clicks", () => {
      const editor = createEditor();
      const events = recordEvents(editor);
      let mapClicks = 0;

      map.on("click", () => {
        mapClicks += 1;
      });

      editor.startEditing(at(10));

      for (const marker of [pointMarker(editor, 10), midpointMarker(editor, 10)]) {
        marker.getElement().dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true }),
        );
      }

      assert.equal(mapClicks, 0);
      assert.deepEqual(eventTypes(events), ["editingstart", "pointclick"]);
      assert.deepEqual(editor.getEditablePointRange(), { startIndex: 5, endIndex: 15 });
      assert.equal(editor.getLatLngs().length, 30);
    });

    it("fires pointclick with the clicked existing point's global index and LatLng", () => {
      const editor = createEditor();
      const events = recordEvents(editor);

      editor.startEditing(at(10));
      pointMarker(editor, 7).fire("click");
      pointMarker(editor, 14).fire("click");

      const clicks = events.filter((event) => event.type === "pointclick");
      assert.deepEqual(
        clicks.map(({ index, latlng }) => ({ index, latlng })),
        [
          { index: 7, latlng: at(7) },
          { index: 14, latlng: at(14) },
        ],
      );
      assert.deepEqual(editor.getEditablePointRange(), {
        startIndex: 5,
        endIndex: 15,
      });
    });

    it("provides pointclick with a LatLng snapshot", () => {
      const editor = createEditor();
      let clickedLatLng;

      editor.startEditing(at(10));
      editor.on("pointclick", ({ latlng }) => {
        clickedLatLng = latlng;
      });
      pointMarker(editor, 7).fire("click");

      assert.notEqual(clickedLatLng, editor._pointRecords[7].latlng);
      clickedLatLng.lat = 0;
      clickedLatLng.lng = 0;
      assert.deepEqual(editor._pointRecords[7].latlng, at(7));
    });

    it("does not fire pointclick for a midpoint marker", () => {
      const editor = createEditor();
      const events = recordEvents(editor);

      editor.startEditing(at(10));
      midpointMarker(editor, 10).fire("click");

      assert.deepEqual(eventTypes(events), ["editingstart"]);
    });

    it("moving a point fires pointchange after the geometry is updated", () => {
      const editor = createEditor();
      const events = recordEvents(editor);
      let seenInHandler = null;

      editor.on("pointchange", (event) => {
        seenInHandler = editor.getLatLngs()[event.index].lat;
      });

      editor.startEditing(at(10));
      drag(pointMarker(editor, 10), new LatLng(36, 140));

      const change = events.find((event) => event.type === "pointchange");

      assert.equal(change.index, 10);
      assert.equal(change.latlng.lat, 36);
      assert.equal(change.previousLatLng.lat, at(10).lat);
      assert.equal(seenInHandler, 36);
      assert.equal(editor.getLatLngs()[10].lat, 36);
    });

    it("gives handlers snapshots that are independent of the library's data", () => {
      const editor = createEditor();

      editor.on("pointchange", (event) => {
        event.latlng.lat = 0;
        event.previousLatLng.lat = 0;
      });

      editor.startEditing(at(10));
      drag(pointMarker(editor, 10), new LatLng(36, 140));

      assert.equal(editor.getLatLngs()[10].lat, 36);
      assert.equal(editor._pointRecords[10].latlng.lat, 36);
    });

    it("inserts a point when a midpoint marker is dragged", () => {
      const editor = createEditor();
      const events = recordEvents(editor);

      editor.startEditing(at(10));
      drag(midpointMarker(editor, 10), new LatLng(35.7, 139.8));

      assert.deepEqual(eventTypes(events), ["editingstart", "pointinsert"]);
      assert.equal(events[1].index, 11);
      assert.equal(editor.getLatLngs().length, 31);
      assert.equal(editor.getLatLngs()[11].lat, 35.7);

      // The range is recalculated around the inserted point.
      assert.deepEqual(markerIndices(editor), range(6, 16));
    });

    it("deletes a point on contextmenu", () => {
      const editor = createEditor();
      const events = recordEvents(editor);

      editor.startEditing(at(10));
      contextmenu(pointMarker(editor, 12));

      assert.deepEqual(eventTypes(events), ["editingstart", "pointdelete"]);
      assert.equal(events[1].index, 12);
      assert.equal(editor.getLatLngs().length, 29);

      // The range is recalculated around the position of the deleted point.
      assert.deepEqual(markerIndices(editor), range(7, 17));
    });

    it("keeps the radius of the session after an insertion and a deletion", () => {
      const editor = createEditor();

      editor.startEditing(at(10), { editablePointRadius: 2 });

      drag(midpointMarker(editor, 10), new LatLng(35.71, 139.81));
      assert.deepEqual(markerIndices(editor), range(9, 13));

      contextmenu(pointMarker(editor, 11));
      assert.deepEqual(markerIndices(editor), range(9, 13));
    });

    it("ignores contextmenu on a midpoint marker", () => {
      const editor = createEditor();
      const events = recordEvents(editor);

      editor.startEditing(at(10));
      contextmenu(midpointMarker(editor, 10));

      assert.deepEqual(eventTypes(events), ["editingstart"]);
      assert.equal(editor.getLatLngs().length, 30);
    });

    it("ends the session after pointdelete when the last point is deleted", () => {
      const editor = createEditor(2);
      const events = recordEvents(editor);

      editor.startEditing(at(0));
      contextmenu(pointMarker(editor, 0));
      contextmenu(pointMarker(editor, 0));

      assert.deepEqual(eventTypes(events), [
        "editingstart",
        "pointdelete",
        "pointdelete",
        "editingend",
      ]);
      assert.equal(editor.getLatLngs().length, 0);
    });
  });

  describe("session lifecycle", () => {
    it("ends the session before replacing geometry and edits the new geometry afterwards", () => {
      const editor = createEditor();
      const events = recordEvents(editor);
      const originalGeometry = editor.getLatLngs().map(({ lat, lng }) => [lat, lng]);
      const endingGeometry = [];
      const replacement = [[1, 2], [4, 5], [7, 8]];

      editor.on("editingend", () => {
        endingGeometry.push(
          editor.getLatLngs().map(({ lat, lng }) => [lat, lng]),
        );
      });

      editor.startEditing(at(10));
      editor.setLatLngs(replacement);

      assert.deepEqual(eventTypes(events), ["editingstart", "editingend"]);
      assert.deepEqual(endingGeometry, [originalGeometry]);
      assert.deepEqual(
        editor.getLatLngs().map(({ lat, lng }) => [lat, lng]),
        replacement,
      );
      assert.equal(editor.getEditablePointRange(), null);
      assert.deepEqual(markerIndices(editor), []);

      editor.startEditing(new LatLng(4, 5));
      assert.deepEqual(markerIndices(editor), [0, 1, 2]);
    });

    it("does not fire editingend when setLatLngs() is called while not editing", () => {
      const editor = createEditor();
      const events = recordEvents(editor);

      editor.setLatLngs([[1, 2], [4, 5]]);

      assert.deepEqual(eventTypes(events), []);
      assert.deepEqual(
        editor.getLatLngs().map(({ lat, lng }) => [lat, lng]),
        [[1, 2], [4, 5]],
      );
    });

    it("refuses to start while disabled, and ends a running session on disable", () => {
      const editor = createEditor();
      const events = recordEvents(editor);

      editor.startEditing(at(10));
      editor.disableEditing();
      assert.deepEqual(eventTypes(events), ["editingstart", "editingend"]);

      let thrown = null;

      try {
        editor.startEditing(at(10));
      } catch (error) {
        thrown = error;
      }

      assert.ok(thrown instanceof EditingDisabledError);
      assert.equal(events.at(-1).type, "editingerror");
      assert.equal(events.at(-1).error, thrown);

      editor.enableEditing();
      editor.startEditing(at(10));
      assert.equal(events.at(-1).type, "editingstart");
    });

    it("can be removed from the map while editing", () => {
      const editor = createEditor();
      const events = recordEvents(editor);

      editor.startEditing(at(10));

      const markers = editorMarkers(editor);

      assert.doesNotThrow(() => map.removeLayer(editor));

      assert.equal(events.at(-1).type, "editingend");
      assert.ok(markers.every((marker) => !map.hasLayer(marker)));
    });

    it("can be removed from the map while idle, and added and edited again", () => {
      const editor = createEditor();

      assert.doesNotThrow(() => map.removeLayer(editor));

      editor.addTo(map);
      editor.startEditing(at(10));

      assert.equal(markerIndices(editor).length, 11);
    });

    it("leaves no layers behind after a full session", () => {
      const editor = createEditor();
      const baseline = layerCount(map);

      editor.startEditing(at(10));
      drag(pointMarker(editor, 10), new LatLng(36, 140));
      drag(midpointMarker(editor, 10), new LatLng(35.7, 139.8));
      contextmenu(pointMarker(editor, 12));
      editor.endEditing();

      assert.equal(layerCount(map), baseline);
    });
  });

  describe("large polylines", () => {
    it("creates markers only for the editable range of a 10,000-point polyline", () => {
      const points = Array.from({ length: 10000 }, (_, i) => [
        35.6 + Math.sin(i / 50) * 0.05,
        139.7 + i * 0.00001,
      ]);

      const editor = new PartiallyEditablePolyline(points, {
        editablePointRadius: 100,
      }).addTo(map);

      editor.startEditing(new LatLng(points[5000][0], points[5000][1]));

      assert.equal(markerIndices(editor).length, 201);
      assert.equal(midpointMarkers(editor).length, 200);
    });
  });
});
