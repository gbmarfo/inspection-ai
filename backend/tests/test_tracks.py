from app.services.platform_ai import link_detections
from app.services.platform_tracks import annotations_at, group_tracks, shape_at


def kf(t, x, y=10, w=10, h=10, track="t1", **extra):
    return {"id": f"{track}-{t}", "trackId": track, "timestampMs": t, "x": x, "y": y, "width": w, "height": h,
            "classification": "car", **extra}


def test_box_interpolates_between_keyframes():
    frames = [kf(0, 10), kf(1000, 30)]
    shape = shape_at(frames, 500)
    assert shape["x"] == 20 and shape["interpolated"] is True
    assert shape_at(frames, 1000)["x"] == 30
    assert shape_at(frames, 0)["interpolated"] is False


def test_track_hidden_outside_its_lifespan():
    frames = [kf(1000, 10), kf(2000, 20)]
    assert shape_at(frames, 500) is None
    assert shape_at(frames, 2500) is None
    assert shape_at(frames, 1990) is not None


def test_outside_keyframe_creates_gap_until_next_keyframe():
    frames = [kf(0, 10), kf(1000, 10, outside=True), kf(2000, 50), kf(3000, 60)]
    assert shape_at(frames, 500)["x"] == 10  # held until it leaves
    assert shape_at(frames, 1000) is None
    assert shape_at(frames, 1500) is None
    assert shape_at(frames, 2000)["x"] == 50
    assert shape_at(frames, 2500)["x"] == 55


def test_legacy_single_frame_box_uses_half_second_window():
    legacy = [{"id": "b1", "timestampMs": 2000, "x": 1, "y": 1, "width": 5, "height": 5}]
    assert shape_at(legacy, 2400) is not None
    assert shape_at(legacy, 2600) is None
    tracked = [kf(2000, 1)]
    assert shape_at(tracked, 2400) is None


def test_polygon_interpolation_requires_matching_vertex_count():
    a = kf(0, 0, points=[[0, 0], [10, 0], [10, 10]])
    b = kf(1000, 0, points=[[10, 10], [20, 10], [20, 20]])
    shape = shape_at([a, b], 500)
    assert shape["points"] == [[5, 5], [15, 5], [15, 15]]
    assert shape["x"] == 5 and shape["width"] == 10

    c = kf(1000, 0, points=[[10, 10], [20, 10], [20, 20], [10, 20]])
    held = shape_at([a, c], 500)
    assert len(held["points"]) == 3


def test_annotations_at_groups_by_track():
    annotations = [kf(0, 0, track="a"), kf(1000, 10, track="a"), kf(0, 50, track="b")]
    visible = {entry["trackId"]: entry for entry in annotations_at(annotations, 500)}
    assert set(visible) == {"a"}
    assert group_tracks(annotations)["a"][0]["timestampMs"] == 0


def test_link_detections_builds_tracks_by_iou_and_label():
    def det(name, x):
        return {"name": name, "x": x, "y": 10, "width": 20, "height": 20, "confidence": 0.9}

    samples = [
        (0, [det("car", 10), det("person", 70)]),
        (500, [det("car", 14), det("person", 72)]),
        (1000, [det("car", 18)]),
        (1500, [det("car", 22), det("car", 60)]),
    ]
    tracks = link_detections(samples)
    by_label = {}
    for keyframes in tracks:
        by_label.setdefault(keyframes[0][1]["name"], []).append([t for t, _ in keyframes])
    assert [0, 500, 1000, 1500] in by_label["car"]
    assert [1500] in by_label["car"]
    assert by_label["person"] == [[0, 500]]
