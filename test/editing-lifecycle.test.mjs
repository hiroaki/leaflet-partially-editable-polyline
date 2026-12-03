import "./support/dom.mjs";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { DivIcon, LatLng, Marker } from "leaflet";

import {
  EditingDisabledError,
  PartiallyEditablePolyline,
} from "../src/leaflet-partially-editable-polyline.js";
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

describe("synchronous editing lifecycle", () => {
  let map;
  let editor;
  let events;
  let handles;

  beforeEach(() => {
    map = createMap();
    editor = new PartiallyEditablePolyline(makePoints(5), {
      editablePointRadius: 1,
    }).addTo(map);
    events = recordEvents(editor);
    handles = [];
    map.on("layeradd", ({ layer }) => {
      if (layer instanceof Marker) handles.push(layer);
    });
  });

  afterEach(() => {
    map.off("layeradd layerremove");
    editor.off("editingend");
    disposeMap(map);
  });

  function assertHandles(current = []) {
    const onMap = [];
    map.eachLayer((layer) => {
      if (layer instanceof Marker) onMap.push(layer);
    });
    assert.equal(onMap.length, current.length, "marker layers on the map");
    assert.ok(current.every((handle) => onMap.includes(handle)));
    for (const handle of handles) {
      const active = current.includes(handle);
      assert.equal(Boolean(handle.getElement()?.isConnected), active);
      assert.equal(handle.listens("dragend"), active);
      if (!active) assert.deepEqual(Object.keys(handle._events ?? {}), []);
      for (const type of ["zoom", "viewreset"]) {
        const subscriptions = (map._events[type] ?? [])
          .filter(({ ctx }) => ctx === handle);
        assert.equal(subscriptions.length, Number(active), type);
      }
    }
  }

  function assertEnded(coordinates = makePoints(5)) {
    assertHandles();
    assert.equal(editor.getEditablePointRange(), null);
    assert.equal(editor._editing, false);
    assert.equal(editor._busy, false);
    assert.equal(editor._editableStart, -1);
    assert.equal(editor._editableEnd, -1);
    assert.equal(editor._pointMarkers.length, 0);
    assert.equal(editor._newPointMarkers.length, 0);
    assert.equal(editor._dragHelpers.length, 0);
    for (const record of editor._pointRecords) {
      assert.equal(record.marker, null);
      assert.equal(record.newPointMarker, null);
    }
    assert.deepEqual(editor.getLatLngs(), coordinates.map((point) => new LatLng(point)));
  }

  function isHandle(layer, kind) {
    return layer instanceof Marker &&
      (layer._editablePointIndex !== undefined ? "vertex" : "midpoint") === kind;
  }

  for (const kind of ["vertex", "midpoint"]) {
    it(`ends from the ${kind} layeradd without leaving its handles or publishing a start`, () => {
      const end = ({ layer }) => {
        if (!isHandle(layer, kind)) return;
        map.off("layeradd", end);
        editor.endEditing();
      };
      map.on("layeradd", end);

      assert.equal(editor.startEditing(at(2)), editor);
      assertEnded();
      assert.deepEqual(eventTypes(events), ["editingend"]);
      assert.equal(handles.length, kind === "vertex" ? 1 : 3);
    });

    it(`suppresses restart during ${kind} layerremove`, () => {
      editor.startEditing(at(2));
      let attempted = false;
      const restart = ({ layer }) => {
        if (!isHandle(layer, kind)) return;
        map.off("layerremove", restart);
        attempted = true;
        assert.equal(editor.startEditing(at(3)), editor);
      };
      map.on("layerremove", restart);

      editor.endEditing();
      assert.equal(attempted, true);
      assertEnded();
      assert.deepEqual(eventTypes(events), ["editingstart", "editingend"]);
    });
  }

  it("preserves a new session started after an interrupted start finishes ending", () => {
    const interrupt = ({ layer }) => {
      if (!isHandle(layer, "midpoint")) return;
      map.off("layeradd", interrupt);
      editor.endEditing();
      editor.startEditing(at(4), { editablePointRadius: 0 });
    };
    map.on("layeradd", interrupt);

    editor.startEditing(at(2));
    assert.deepEqual(editor.getEditablePointRange(), { startIndex: 4, endIndex: 4 });
    assert.deepEqual(eventTypes(events), ["editingend", "editingstart"]);
    assert.equal(events.at(-1).index, 4);
    assertHandles([handles.at(-1)]);
    editor.endEditing();
    assertEnded();
  });

  for (const operation of ["endEditing", "disableEditing", "remove", "setLatLngs"]) {
    it(`suppresses restart from editingend during ${operation} and allows a later explicit start`, () => {
      const replacement = [[10, 20], [11, 21]];
      const oldCoordinates = editor.getLatLngs();
      editor.startEditing(at(2));
      const oldHandles = [...handles];
      editor.once("editingend", () => {
        assert.equal(editor.getEditablePointRange(), null);
        assert.ok(editor.getLatLngs() === oldCoordinates);
        assert.equal(editor.startEditing(at(1)), editor);
      });
      editor[operation](replacement);

      const replacing = operation === "setLatLngs";
      assertEnded(replacing ? replacement : makePoints(5));
      assert.deepEqual(eventTypes(events), ["editingstart", "editingend"]);

      if (operation === "remove") {
        assert.equal(map.hasLayer(editor), false);
        editor.addTo(map);
      }
      if (operation === "disableEditing") {
        assert.throws(() => editor.startEditing(at(1)), EditingDisabledError);
        editor.enableEditing();
      }
      const center = replacing ? new LatLng(replacement[0]) : at(1);
      assert.equal(editor.startEditing(center, { editablePointRadius: 0 }), editor);
      assert.deepEqual(editor.getEditablePointRange(), {
        startIndex: replacing ? 0 : 1,
        endIndex: replacing ? 0 : 1,
      });
      const before = editor.getLatLngs().map(({ lat, lng }) => [lat, lng]);
      const eventCount = events.length;
      for (const handle of oldHandles) {
        handle.fire("click");
        drag(handle, at(20));
        handle.fire("contextmenu");
      }
      assert.deepEqual(editor.getLatLngs().map(({ lat, lng }) => [lat, lng]), before);
      assert.equal(events.length, eventCount);
      assertHandles([handles.at(-1)]);
      editor.endEditing();
      assertEnded(replacing ? replacement : makePoints(5));
    });
  }

  it("switches center after validating the request and suppresses competing starts", () => {
    editor.startEditing(at(1));
    const previousHandles = [...handles];
    assert.throws(() => editor.startEditing(2), TypeError);
    assert.throws(() => editor.startEditing(at(2), { editablePointRadius: -1 }), RangeError);
    assert.deepEqual(editor.getEditablePointRange(), { startIndex: 0, endIndex: 2 });
    assertHandles(previousHandles);

    editor.once("editingend", () => {
      assert.equal(editor.startEditing(at(0)), editor);
    });
    editor.startEditing(at(4));
    assert.deepEqual(editor.getEditablePointRange(), { startIndex: 3, endIndex: 4 });
    assert.deepEqual(eventTypes(events), ["editingstart", "editingend", "editingstart"]);
    assert.equal(events.at(-1).index, 4);
    assertHandles(handles.slice(previousHandles.length));
  });

  for (const operation of ["remove", "disableEditing", "setLatLngs"]) {
    it(`abandons a center switch when editingend listeners call ${operation}`, () => {
      editor.startEditing(at(2));
      const replacement = [[10, 20]];
      editor.once("editingend", () => editor[operation](replacement));

      assert.equal(editor.startEditing(at(4)), editor);
      assertEnded(operation === "setLatLngs" ? replacement : makePoints(5));
      assert.deepEqual(eventTypes(events), ["editingstart", "editingend"]);
    });
  }

  it("suppresses starts during the polyline's own layerremove and remove notifications", () => {
    editor.startEditing(at(2));
    let attempts = 0;
    const restart = () => {
      attempts += 1;
      assert.equal(editor.startEditing(undefined), editor);
      assert.equal(editor.startEditing(at(2)), editor);
    };
    map.on("layerremove", ({ layer }) => {
      if (layer === editor) restart();
    });
    editor.once("remove", restart);

    editor.remove();
    assert.equal(attempts, 2);
    assertEnded();
    assert.deepEqual(eventTypes(events), ["editingstart", "editingend"]);
  });

  it("suppresses invalid arguments even after a nested disableEditing returns", () => {
    editor.startEditing(at(2));
    editor.once("editingend", () => {
      assert.equal(editor.startEditing(undefined), editor);
      editor.disableEditing();
      assert.equal(editor.startEditing(at(2)), editor);
      assert.equal(editor.startEditing(undefined), editor);
    });

    editor.endEditing();
    assertEnded();
    assert.deepEqual(eventTypes(events), ["editingstart", "editingend"]);
    assert.throws(() => editor.startEditing(at(2)), EditingDisabledError);
    assert.deepEqual(eventTypes(events), ["editingstart", "editingend", "editingerror"]);
  });

  it("restores start behavior after an editingend listener throws during a nested teardown", () => {
    editor.startEditing(at(2));
    editor.once("editingend", () => { throw new Error("listener failed"); });
    assert.throws(() => editor.setLatLngs([[10, 20]]), /listener failed/);
    assertEnded();

    editor.startEditing(at(2));
    assert.deepEqual(editor.getEditablePointRange(), { startIndex: 1, endIndex: 3 });
    assert.deepEqual(eventTypes(events), ["editingstart", "editingend", "editingstart"]);
  });

  it("releases hidden handles and drag lines through repeated edit and end cycles", () => {
    for (let cycle = 0; cycle < 3; cycle += 1) {
      editor.startEditing(at(2));
      const marker = pointMarker(editor, 2);
      assertHandles(handles.slice(-5));
      marker.fire("dragstart");
      const helpers = [...editor._dragHelpers];
      assert.equal(helpers.length, 2);
      assert.equal(editor._busy, true);
      assert.ok(handles.slice(-5).some((handle) => !map.hasLayer(handle)));

      editor.endEditing();
      assertEnded();
      assert.ok(helpers.every((helper) => !map.hasLayer(helper)));
    }
    assert.deepEqual(eventTypes(events), [
      "editingstart", "editingend", "editingstart", "editingend", "editingstart", "editingend",
    ]);
  });

  describe("recovery after interrupted removal", () => {
    function interruptRemoval(matches, beforeThrow = () => {}) {
      const error = new Error("layerremove listener failed");
      const removed = [];
      const listener = ({ layer }) => {
        removed.push(layer);
        if (matches(layer)) {
          beforeThrow();
          throw error;
        }
      };
      map.on("layerremove", listener);
      return { error, removed, repair: () => map.off("layerremove", listener) };
    }

    function assertOldHandlesInert(oldHandles) {
      const coordinates = editor.getLatLngs().map(({ lat, lng }) => [lat, lng]);
      const count = events.length;
      for (const handle of oldHandles) {
        handle.fire("click");
        drag(handle, at(20));
        handle.fire("contextmenu");
      }
      assert.deepEqual(editor.getLatLngs().map(({ lat, lng }) => [lat, lng]), coordinates);
      assert.equal(events.length, count);
    }

    function assertStartBlocked() {
      assert.equal(editor.startEditing(at(7), { editablePointRadius: 0 }), editor);
      assert.equal(editor.startEditing(undefined), editor);
      assert.equal(editor.getEditablePointRange(), null);
    }

    for (const kind of ["vertex", "midpoint"]) {
      it(`propagates a ${kind} removal failure and recovers only on explicit retry`, () => {
        editor.setLatLngs(makePoints(9)).startEditing(at(2));
        const oldHandles = [...handles];
        const failure = interruptRemoval((layer) => isHandle(layer, kind));
        assert.throws(() => editor.endEditing(), (error) => error === failure.error);
        const removedCount = kind === "vertex" ? 1 : 4;
        assert.equal(failure.removed.length, removedCount);
        assert.equal(oldHandles.filter((layer) => map.hasLayer(layer)).length, 5 - removedCount);
        assert.deepEqual(eventTypes(events), ["editingstart"]);

        assertStartBlocked();
        assertOldHandlesInert(oldHandles);
        assert.equal(failure.removed.length, removedCount);
        assert.equal(handles.length, 5);
        failure.repair();

        editor.endEditing();
        assert.equal(editor.endEditing(), editor);
        assertEnded(makePoints(9));
        assert.deepEqual(eventTypes(events), ["editingstart", "editingend"]);

        editor.startEditing(at(7), { editablePointRadius: 0 });
        assert.deepEqual(editor.getEditablePointRange(), { startIndex: 7, endIndex: 7 });
        const marker = pointMarker(editor, 7);
        assertHandles([marker]);
        assertOldHandlesInert(oldHandles);
        drag(marker, at(15));
        assert.deepEqual(editor.getLatLngs()[7], at(15));
        editor.endEditing();
        editor.remove();
        const expected = makePoints(9);
        expected[7] = [at(15).lat, at(15).lng];
        assertEnded(expected);
        assert.equal(map.hasLayer(editor), false);
        assert.deepEqual(eventTypes(events), [
          "editingstart", "editingend", "editingstart", "pointchange", "editingend",
        ]);
      });
    }

    it("retains cleanup ownership after a second failure and keeps unrelated subscriptions", () => {
      editor.startEditing(at(2));
      const editorHandles = [...handles];
      const unrelated = new Marker(at(0), { icon: new DivIcon() }).addTo(map);
      assert.ok(handles.pop() === unrelated);
      let zoomCalls = 0;
      const onZoom = () => { zoomCalls += 1; };
      map.on("zoom", onZoom);
      const first = interruptRemoval((layer) => editorHandles.includes(layer));
      assert.throws(() => editor.endEditing(), (error) => error === first.error);
      assert.equal(first.removed.length, 1);
      first.repair();

      const second = interruptRemoval((layer) => editorHandles.includes(layer), () => {
        assert.equal(editor.endEditing(), editor);
        assertStartBlocked();
      });
      assert.throws(() => editor.endEditing(), (error) => error === second.error);
      assert.equal(second.removed.length, 1);
      assert.deepEqual(eventTypes(events), ["editingstart"]);
      assert.equal(editorHandles.filter((layer) => map.hasLayer(layer)).length, 3);
      second.repair();

      editor.once("editingend", assertStartBlocked);
      editor.endEditing();
      assert.equal(map.hasLayer(unrelated), true);
      for (const type of ["zoom", "viewreset"]) {
        assert.equal(map._events[type].filter(({ ctx }) => ctx === unrelated).length, 1);
      }
      map.fire("zoom");
      assert.equal(zoomCalls, 1);
      unrelated.remove();
      map.off("zoom", onZoom);
      assertEnded();
      assert.deepEqual(eventTypes(events), ["editingstart", "editingend"]);
    });

    it("keeps a second editor usable while the first awaits recovery", () => {
      editor.startEditing(at(2));
      const oldHandles = [...handles];
      const failure = interruptRemoval((layer) => oldHandles.includes(layer));
      assert.throws(() => editor.endEditing(), (error) => error === failure.error);
      failure.repair();

      assertStartBlocked();
      const other = new PartiallyEditablePolyline(makePoints(3)).addTo(map);
      other.startEditing(at(1), { editablePointRadius: 0 });
      assert.deepEqual(other.getEditablePointRange(), { startIndex: 1, endIndex: 1 });
      const otherMarker = pointMarker(other, 1);
      editor.endEditing();
      assertHandles([otherMarker]);
      other.remove();
      assertEnded();
    });

    it("recovers drag lines and hidden handles after helper removal fails", () => {
      editor.startEditing(at(2));
      const marker = pointMarker(editor, 2);
      marker.fire("dragstart");
      const helpers = [...editor._dragHelpers];
      assert.equal(helpers.length, 2);
      assert.ok(handles.some((handle) => !map.hasLayer(handle)));

      const failure = interruptRemoval((layer) => helpers.includes(layer));
      assert.throws(() => editor.endEditing(), (error) => error === failure.error);
      assert.equal(failure.removed.length, 1);
      assert.ok(map.hasLayer(helpers[1]));
      assert.ok(map.hasLayer(marker));
      assertStartBlocked();
      assertOldHandlesInert(handles);
      assert.ok(map.hasLayer(helpers[1]));
      failure.repair();

      editor.endEditing();
      assertEnded();
      assert.ok(helpers.every((helper) => !map.hasLayer(helper)));
      assert.deepEqual(eventTypes(events), ["editingstart", "editingend"]);
    });

    it("recovers a handle whose temporary removal during drag start was interrupted", () => {
      editor.startEditing(at(2));
      const marker = pointMarker(editor, 2);
      const failure = interruptRemoval((layer) => layer instanceof Marker);
      assert.throws(() => marker.fire("dragstart"), (error) => error === failure.error);
      assert.equal(failure.removed.length, 1);
      const helpers = [...editor._dragHelpers];
      assert.equal(helpers.length, 2);
      assertStartBlocked();
      assertOldHandlesInert(handles);
      assert.equal(failure.removed.length, 1);
      failure.repair();

      editor.endEditing();
      assertEnded();
      assert.ok(helpers.every((helper) => !map.hasLayer(helper)));
      assert.deepEqual(eventTypes(events), ["editingstart", "editingend"]);
    });

    for (const operation of ["disable", "replace", "remove", "switch center"]) {
      it(`recovers after attempting to ${operation}`, () => {
        const replacement = [[10, 20], [11, 21]];
        const switchCenter = () => editor.startEditing(at(4), { editablePointRadius: 0 });
        const invoke = {
          disable: () => editor.disableEditing(),
          replace: () => editor.setLatLngs(replacement),
          remove: () => editor.remove(),
          "switch center": switchCenter,
        }[operation];

        editor.startEditing(at(2));
        const oldCoordinates = editor.getLatLngs();
        const failure = interruptRemoval((layer) => layer instanceof Marker);
        assert.throws(invoke, (error) => error === failure.error);
        assert.ok(editor.getLatLngs() === oldCoordinates);
        assert.ok(map.hasLayer(editor));
        assertStartBlocked();
        assert.deepEqual(eventTypes(events), ["editingstart"]);
        failure.repair();

        if (operation === "replace") {
          assert.throws(() => editor.setLatLngs([replacement]), /Nested coordinate arrays/);
          assertStartBlocked();
          assert.ok(editor.getLatLngs() === oldCoordinates);
        }
        if (operation === "remove" || operation === "switch center") editor.endEditing();
        invoke();
        if (operation === "switch center") {
          assert.deepEqual(editor.getEditablePointRange(), { startIndex: 4, endIndex: 4 });
          assert.deepEqual(eventTypes(events), ["editingstart", "editingend", "editingstart"]);
          editor.endEditing();
        }
        if (operation === "remove") assert.equal(map.hasLayer(editor), false);
        if (operation === "disable") {
          assert.throws(() => editor.startEditing(at(2)), EditingDisabledError);
          editor.enableEditing();
        }
        assertEnded(operation === "replace" ? replacement : makePoints(5));
      });
    }

    for (const operation of ["move", "insert", "delete"]) {
      it(`recovers a failed rebuild after a committed ${operation}`, () => {
        editor.startEditing(at(2));
        const oldHandles = [...handles];
        const moved = at(12);
        const expected = makePoints(5);
        const marker = operation === "insert" ? midpointMarker(editor, 2) : pointMarker(editor, 2);
        const deletes = operation === "delete";
        if (deletes) {
          expected.splice(2, 1);
        } else {
          const index = operation === "move" ? 2 : 3;
          const replaced = operation === "move" ? 1 : 0;
          expected.splice(index, replaced, [moved.lat, moved.lng]);
          marker.fire("dragstart");
          marker.setLatLng(moved);
        }

        const failure = interruptRemoval((layer) => oldHandles.includes(layer));
        assert.throws(
          () => marker.fire(deletes ? "contextmenu" : "dragend"),
          (error) => error === failure.error,
        );
        assert.deepEqual(editor.getLatLngs(), expected.map((point) => new LatLng(point)));
        assertStartBlocked();
        assertOldHandlesInert(oldHandles);
        assert.deepEqual(eventTypes(events), ["editingstart"]);
        failure.repair();

        editor.endEditing();
        assertEnded(expected);
        assert.deepEqual(eventTypes(events), ["editingstart", "editingend"]);
      });
    }

    it("does not resend editingend when its listener throws after recovery", () => {
      editor.startEditing(at(2));
      const failure = interruptRemoval((layer) => layer instanceof Marker);
      assert.throws(() => editor.endEditing(), (error) => error === failure.error);
      failure.repair();

      const notificationError = new Error("editingend listener failed");
      editor.once("editingend", () => {
        assertEnded();
        assert.equal(editor.endEditing(), editor);
        assertStartBlocked();
        throw notificationError;
      });
      assert.throws(() => editor.endEditing(), (error) => error === notificationError);
      assert.equal(editor.endEditing(), editor);
      assert.deepEqual(eventTypes(events), ["editingstart", "editingend"]);
      editor.startEditing(at(2));
      assert.deepEqual(eventTypes(events), ["editingstart", "editingend", "editingstart"]);
    });
  });
});
