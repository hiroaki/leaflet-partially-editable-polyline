import "./support/dom.mjs";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { DivIcon, LatLng, Marker, Polyline } from "leaflet";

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
  let guides;

  beforeEach(() => {
    map = createMap();
    editor = new PartiallyEditablePolyline(makePoints(5), {
      editablePointRadius: 1,
    }).addTo(map);
    events = recordEvents(editor);
    handles = [];
    guides = [];
    map.on("layeradd", ({ layer }) => {
      if (layer instanceof Marker) handles.push(layer);
      if (layer instanceof Polyline && layer.options.dashArray === "5,1") guides.push(layer);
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
      const editorSubscriptions = Object.values(handle._events ?? {}).flat()
        .filter((listener) => listener?.ctx instanceof PartiallyEditablePolyline);
      assert.equal(editorSubscriptions.length, active ? 5 : 0);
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
    assert.ok(guides.every((guide) => !map.hasLayer(guide)));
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

  it("blocks start during generation before and after an inner end", () => {
    let attempted = false;
    const interrupt = ({ layer }) => {
      if (!isHandle(layer, "midpoint")) return;
      map.off("layeradd", interrupt);
      attempted = true;
      assert.equal(editor.startEditing(undefined), editor);
      assert.equal(editor.startEditing(at(4)), editor);
      assert.deepEqual(editor.getEditablePointRange(), { startIndex: 1, endIndex: 3 });

      assert.equal(editor.endEditing(), editor);
      assert.equal(editor.getEditablePointRange(), null);
      assert.equal(map.hasLayer(layer), true);
      assert.deepEqual(eventTypes(events), []);
      assert.equal(editor.startEditing(at(4), { editablePointRadius: 0 }), editor);
    };
    map.on("layeradd", interrupt);

    editor.startEditing(at(2));
    assert.equal(attempted, true);
    assertEnded();
    assert.deepEqual(eventTypes(events), ["editingend"]);
    editor.startEditing(at(4), { editablePointRadius: 0 });
    assert.deepEqual(editor.getEditablePointRange(), { startIndex: 4, endIndex: 4 });
    assert.deepEqual(eventTypes(events), ["editingend", "editingstart"]);
    assert.equal(events.at(-1).index, 4);
    assertHandles([handles.at(-1)]);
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
    assert.throws(() => editor.startEditing("2"), TypeError);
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
      const helpers = guides.filter((guide) => map.hasLayer(guide));
      assert.equal(helpers.length, 2);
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
        const removedCount = oldHandles.findIndex((layer) => isHandle(layer, kind)) + 1;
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
      const helpers = guides.filter((guide) => map.hasLayer(guide));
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
      const helpers = guides.filter((guide) => map.hasLayer(guide));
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

    for (const [operation, notification] of [
      ["move", "pointchange"],
      ["insert", "pointinsert"],
      ["delete", "pointdelete"],
    ]) {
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
        assert.deepEqual(eventTypes(events), ["editingstart", notification]);
        failure.repair();

        editor.endEditing();
        assertEnded(expected);
        assert.deepEqual(eventTypes(events), ["editingstart", notification, "editingend"]);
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

  describe("outer editing operation", () => {
    for (const [operation, event, range] of [
      ["move", "pointchange", [1, 3]],
      ["insert", "pointinsert", [2, 4]],
      ["delete", "pointdelete", [1, 3]],
    ]) {
      it(`publishes a committed ${operation} before the old layers begin to retire`, () => {
        editor.startEditing(at(2));
        const oldHandles = [...handles];
        const deleted = operation === "delete";
        const inserted = operation === "insert";
        const marker = inserted ? midpointMarker(editor, 2) : pointMarker(editor, 2);
        const position = at(15);
        const host = makePoints(5);
        if (!deleted) marker.fire("dragstart");
        editor.on(event, ({ index, latlng }) => {
          assert.equal(editor.startEditing(undefined), editor);
          assert.equal(editor.startEditing(at(0)), editor);
          assert.deepEqual(editor.getEditablePointRange(), {
            startIndex: range[0], endIndex: range[1],
          });
          assert.ok(map.hasLayer(marker));
          assert.equal(handles.length, oldHandles.length);
          if (deleted) {
            host.splice(index, 1);
          } else {
            host.splice(index, inserted ? 0 : 1, [latlng.lat, latlng.lng]);
          }
          assert.deepEqual(editor.getLatLngs(), host.map((point) => new LatLng(point)));
          marker.fire("contextmenu").fire("dragend").fire("click");
        });

        map.once("layerremove", () => {
          assert.deepEqual(eventTypes(events), ["editingstart", event]);
          assert.equal(editor.startEditing(undefined), editor);
          assert.equal(editor.endEditing(), editor);
          assert.equal(editor.getEditablePointRange(), null);
          assert.deepEqual(eventTypes(events), ["editingstart", event]);
        });
        editor.once("editingend", () => {
          assertEnded(host);
          editor.remove();
        });
        if (!deleted) marker.setLatLng(position);
        marker.fire(deleted ? "contextmenu" : "dragend");

        assert.deepEqual(eventTypes(events), ["editingstart", event, "editingend"]);
        assert.equal(map.hasLayer(editor), false);
        assert.equal(handles.length, oldHandles.length);
        assertEnded(host);
      });
    }

    it("finishes dispatching a point event before cleanup, even when a listener ends editing", () => {
      editor.startEditing(at(2));
      const trace = [];
      editor.on("pointdelete", () => {
        assert.equal(editor.endEditing(), editor);
        assert.equal(editor.getEditablePointRange(), null);
        assertHandles(handles);
        trace.push("first listener");
      });
      editor.on("pointdelete", () => trace.push("second listener"));
      editor.on("editingend", () => {
        assertHandles();
        trace.push("end");
      });

      pointMarker(editor, 2).fire("contextmenu");
      assert.deepEqual(trace, ["first listener", "second listener", "end"]);
    });

    it("replaces geometry synchronously during regeneration and ends after all removals", () => {
      editor.startEditing(at(2));
      const marker = pointMarker(editor, 2);
      const replacement = [[10, 20]];
      const trace = [];
      editor.on("pointchange", ({ index }) => {
        assert.equal(index, 2);
        assert.deepEqual(editor.getLatLngs()[index], at(12));
        trace.push("change");
      });
      marker.fire("dragstart");
      map.once("layerremove", () => {
        assert.equal(editor.setLatLngs(replacement), editor);
        assert.deepEqual(editor.getLatLngs(), [new LatLng(replacement[0])]);
        assert.equal(editor.getEditablePointRange(), null);
        trace.push("replace");
      });
      editor.on("editingend", () => {
        assertEnded(replacement);
        trace.push("end");
      });

      marker.setLatLng(at(12)).fire("dragend");
      assert.deepEqual(trace, ["change", "replace", "end"]);
    });

    it("lets later point listeners see the geometry that a prior listener replaced", () => {
      editor.startEditing(at(2));
      const replacement = [[10, 20]];
      let secondListenerRan = false;
      editor.on("pointdelete", () => editor.setLatLngs(replacement));
      editor.on("pointdelete", ({ index }) => {
        assert.equal(index, 2);
        assert.deepEqual(editor.getLatLngs(), [new LatLng(replacement[0])]);
        assertHandles(handles);
        secondListenerRan = true;
      });
      editor.on("editingend", () => assert.equal(secondListenerRan, true));

      pointMarker(editor, 2).fire("contextmenu");
      assertEnded(replacement);
      assert.deepEqual(eventTypes(events), ["editingstart", "pointdelete", "editingend"]);
    });

    it("keeps start suppressed through redraw after an ordinary setter ends editing", () => {
      editor.startEditing(at(2));
      const redraw = editor.redraw;
      let called = false;
      editor.redraw = function () {
        called = true;
        assert.deepEqual(eventTypes(events), ["editingstart", "editingend"]);
        assert.equal(editor.startEditing(undefined), editor);
        return redraw.call(this);
      };
      editor.setLatLngs([[10, 20]]);
      assert.equal(called, true);
      editor.startEditing(new LatLng(10, 20));
      assert.deepEqual(eventTypes(events), ["editingstart", "editingend", "editingstart"]);
    });

    for (const failure of [false, true]) {
      it(`recovers guides when the first guide's layeradd ${failure ? "throws" : "ends editing"}`, () => {
        editor.startEditing(at(2));
        const marker = pointMarker(editor, 2);
        const error = new Error("guide layeradd");
        map.once("layeradd", ({ layer }) => {
          assert.ok(guides.includes(layer));
          assert.equal(editor.startEditing(undefined), editor);
          if (failure) throw error;
          editor.endEditing();
          assert.equal(editor.getEditablePointRange(), null);
          assert.ok(map.hasLayer(layer));
        });
        editor.on("editingend", () => assertEnded());

        if (failure) {
          assert.throws(() => marker.fire("dragstart"), (caught) => caught === error);
          assert.equal(guides.length, 1);
          assert.ok(map.hasLayer(guides[0]));
          assert.equal(editor.startEditing(undefined), editor);
          assert.deepEqual(eventTypes(events), ["editingstart"]);
          editor.endEditing();
        } else {
          marker.fire("dragstart");
        }
        assert.equal(guides.length, 1);
        assertEnded();
        assert.deepEqual(eventTypes(events), ["editingstart", "editingend"]);
      });
    }

    it("allows a different editor to start while this editor is hiding a handle", () => {
      const other = new PartiallyEditablePolyline(makePoints(3)).addTo(map);
      editor.startEditing(at(2));
      const marker = pointMarker(editor, 2);
      map.once("layerremove", ({ layer }) => {
        assert.ok(handles.includes(layer));
        assert.equal(editor.startEditing(undefined), editor);
        other.startEditing(at(1), { editablePointRadius: 0 });
        editor.endEditing();
      });
      marker.fire("dragstart");
      assert.deepEqual(other.getEditablePointRange(), { startIndex: 1, endIndex: 1 });
      assertHandles([pointMarker(other, 1)]);
      other.remove();
      assertEnded();
    });

    it("leaves a committed change available for recovery when delivery throws", () => {
      editor.startEditing(at(2));
      const error = new Error("pointdelete listener failed");
      let receivedLater = false;
      let removals = 0;
      map.on("layerremove", () => { removals += 1; });
      editor.on("pointdelete", () => {
        editor.endEditing();
        throw error;
      });
      editor.on("pointdelete", () => { receivedLater = true; });

      assert.throws(() => pointMarker(editor, 2).fire("contextmenu"), (caught) => caught === error);
      assert.equal(receivedLater, false);
      assert.equal(removals, 0);
      assert.equal(editor.getLatLngs().length, 4);
      assert.equal(editor.getEditablePointRange(), null);
      assert.equal(editor.startEditing(at(4)), editor);
      assert.deepEqual(eventTypes(events), ["editingstart", "pointdelete"]);

      editor.endEditing();
      const remaining = makePoints(5).filter((_, index) => index !== 2);
      assertEnded(remaining);
      assert.deepEqual(eventTypes(events), ["editingstart", "pointdelete", "editingend"]);
    });

    it("waits for explicit recovery if a removal listener requests end then throws", () => {
      editor.startEditing(at(2));
      const error = new Error("layerremove listener ended then failed");
      const retired = [];
      map.on("layerremove", ({ layer }) => retired.push(layer));
      map.once("layerremove", () => {
        assert.equal(editor.endEditing(), editor);
        assert.equal(editor.getEditablePointRange(), null);
        throw error;
      });
      editor.on("editingend", () => assertHandles());

      assert.throws(() => pointMarker(editor, 2).fire("contextmenu"), (caught) => caught === error);
      assert.equal(retired.length, 1);
      assert.equal(editor.startEditing(undefined), editor);
      assert.deepEqual(eventTypes(events), ["editingstart", "pointdelete"]);
      editor.endEditing();

      assert.equal(retired.length, 5);
      assert.equal(new Set(retired).size, 5);
      assert.deepEqual(eventTypes(events), ["editingstart", "pointdelete", "editingend"]);
    });

    it("notifies once after complete regeneration cleanup even if editingend throws", () => {
      editor.startEditing(at(2));
      const error = new Error("editingend listener failed");
      editor.once("editingend", () => {
        assertHandles();
        throw error;
      });
      map.once("layerremove", () => editor.endEditing());

      assert.throws(() => pointMarker(editor, 2).fire("contextmenu"), (caught) => caught === error);
      editor.endEditing();
      assert.deepEqual(eventTypes(events), ["editingstart", "pointdelete", "editingend"]);
      assertHandles();
    });

    for (const failure of [false, true]) {
      it(`preserves a host dragend listener after ${failure ? "an interrupted" : "normal"} removal`, () => {
        editor.startEditing(at(2));
        const marker = handles[0];
        const context = { calls: 0 };
        marker.on("dragend", function () { this.calls += 1; }, context);
        if (failure) {
          const error = new Error("interrupted layerremove");
          map.once("layerremove", () => { throw error; });
          assert.throws(() => editor.endEditing(), (caught) => caught === error);
        }
        editor.endEditing();
        marker.fire("dragend");
        assert.equal(context.calls, 1);
        assertEnded();
        assert.deepEqual(eventTypes(events), ["editingstart", "editingend"]);
      });
    }
  });
});
