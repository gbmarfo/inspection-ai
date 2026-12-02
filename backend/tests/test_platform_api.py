import io
import json
import zipfile

import pytest

from .conftest import png_bytes


def create_project(client, **overrides):
    body = {"name": "Vehicles", "taskType": "mixed", "labels": ["car", "person"], **overrides}
    response = client.post("/api/platform/projects", json=body)
    assert response.status_code == 201, response.text
    return response.json()


def upload_image(client, name="street.png"):
    response = client.post(
        "/api/images/upload",
        files={"files": (name, png_bytes(), "image/png")},
        data={"runInference": "false"},
    )
    assert response.status_code == 200, response.text
    return response.json()[0]


def upload_video(client, make_video, name="moving.mp4"):
    response = client.post(
        "/api/images/upload",
        files={"files": (name, make_video(), "video/mp4")},
        data={"runInference": "false"},
    )
    assert response.status_code == 200, response.text
    return response.json()[0]


def add_item(client, project_id, image_id):
    response = client.post(f"/api/platform/projects/{project_id}/items", json={"imageIds": [image_id]})
    assert response.status_code == 201, response.text
    assert response.json()["added"] == [image_id]


def box(**overrides):
    return {"label": "car", "classification": "car", "severity": "Low", "status": "info",
            "x": 20, "y": 20, "width": 40, "height": 50, **overrides}


def test_seeded_sample_projects_reuse_inspection_media(client):
    projects = {p["id"]: p for p in client.get("/api/platform/projects").json()}
    components = projects["ap-sample-components"]
    assert components["itemCount"] >= 10
    assert {label["name"] for label in components["labels"]} >= {"Corrosion / Rust", "Hardware Loose"}
    assert projects["ap-sample-video"]["videoCount"] == 1

    stats = client.get("/api/platform/projects/ap-sample-components/stats").json()
    assert stats["annotationCount"] > 0 and stats["aiGeneratedCount"] > 0


def test_project_and_label_lifecycle(client):
    project = create_project(client)
    assert [label["name"] for label in project["labels"]] == ["car", "person"]
    assert len({label["color"] for label in project["labels"]}) == 2

    duplicate = client.post(f"/api/platform/projects/{project['id']}/labels", json={"name": "CAR"})
    assert duplicate.status_code == 409

    assert client.post("/api/platform/projects", json={"name": " "}).status_code == 400
    assert client.post("/api/platform/projects", json={"name": "x", "taskType": "bogus"}).status_code == 400

    patched = client.patch(f"/api/platform/projects/{project['id']}", json={"taskType": "detection"}).json()
    assert patched["taskType"] == "detection"

    assert client.delete(f"/api/platform/projects/{project['id']}").status_code == 204
    assert client.get(f"/api/platform/projects/{project['id']}").status_code == 404


def test_item_workflow_and_label_rename_cascade(client):
    project = create_project(client)
    image = upload_image(client)
    add_item(client, project["id"], image["id"])

    items = client.get(f"/api/platform/projects/{project['id']}/items").json()
    assert items[0]["status"] == "todo" and items[0]["annotationCount"] == 0

    created = client.post(f"/api/images/{image['id']}/annotations", json=box()).json()
    assert len(created["boxes"]) == 1
    item = client.get(f"/api/platform/items/{image['id']}").json()
    assert item["workflowStatus"] == "in_progress"

    done = client.patch(f"/api/platform/items/{image['id']}", json={"status": "done"}).json()
    assert done["workflowStatus"] == "done"
    assert client.patch(f"/api/platform/items/{image['id']}", json={"status": "nope"}).status_code == 400
    assert client.get(f"/api/platform/projects/{project['id']}").json()["progress"] == 100

    car = next(l for l in project["labels"] if l["name"] == "car")
    client.patch(f"/api/platform/labels/{car['id']}", json={"name": "vehicle"})
    refreshed = client.get(f"/api/images/{image['id']}").json()
    assert refreshed["boxes"][0]["classification"] == "vehicle"

    assert client.delete(f"/api/platform/labels/{car['id']}").status_code == 409
    person = next(l for l in project["labels"] if l["name"] == "person")
    assert client.delete(f"/api/platform/labels/{car['id']}", params={"reassignTo": person["id"]}).status_code == 204
    assert client.get(f"/api/images/{image['id']}").json()["boxes"][0]["classification"] == "person"


def test_image_belongs_to_one_project(client):
    first, second = create_project(client), create_project(client, name="Other")
    image = upload_image(client)
    add_item(client, first["id"], image["id"])
    result = client.post(f"/api/platform/projects/{second['id']}/items", json={"imageIds": [image["id"], "missing"]}).json()
    assert result["added"] == []
    assert {s["reason"] for s in result["skipped"]} == {"belongs to another project", "not found"}


def test_adding_annotated_library_images_adopts_their_classes(client):
    project = create_project(client, labels=[])
    assert client.delete("/api/platform/items/img-3").status_code == 204
    assert client.get("/api/images/img-3").json()["boxes"]
    client.post(f"/api/platform/projects/{project['id']}/items", json={"imageIds": ["img-3"]})
    names = {l["name"] for l in client.get(f"/api/platform/projects/{project['id']}").json()["labels"]}
    assert names == {"Corrosion / Rust", "Structure Tag Missing"}
    assert client.get("/api/platform/items/img-3").json()["workflowStatus"] == "in_progress"


def _setup_labeled_project(client):
    project = create_project(client)
    image = upload_image(client)
    add_item(client, project["id"], image["id"])
    client.post(f"/api/images/{image['id']}/annotations", json=box(id="t-box1"))
    client.post(
        f"/api/images/{image['id']}/annotations",
        json=box(id="t-poly1", label="person", classification="person", x=10, y=10, width=20, height=20,
                 points=[[10, 10], [30, 10], [30, 30]]),
    )
    return project, image


def _zip(response):
    assert response.status_code == 200, response.text
    return zipfile.ZipFile(io.BytesIO(response.content))


def test_export_coco(client):
    project, image = _setup_labeled_project(client)
    archive = _zip(client.get(f"/api/platform/projects/{project['id']}/export", params={"format": "coco", "valPercent": 0}))
    names = archive.namelist()
    assert "annotations/instances_train.json" in names
    assert any(n.startswith("images/train/") for n in names)
    coco = json.loads(archive.read("annotations/instances_train.json"))
    assert [c["name"] for c in coco["categories"]] == ["car", "person"]
    assert coco["images"][0]["width"] == 200 and coco["images"][0]["height"] == 100
    car, person = coco["annotations"]
    assert car["bbox"] == [40.0, 20.0, 80.0, 50.0] and car["segmentation"] == []
    assert person["segmentation"] == [[20.0, 10.0, 60.0, 10.0, 60.0, 30.0]]
    assert person["area"] == 400.0


def test_export_yolo_and_seg_and_voc(client):
    project, _ = _setup_labeled_project(client)
    base = f"/api/platform/projects/{project['id']}/export"

    detect = _zip(client.get(base, params={"format": "yolo", "valPercent": 0}))
    label_file = next(n for n in detect.namelist() if n.startswith("labels/train/"))
    lines = detect.read(label_file).decode().strip().splitlines()
    assert lines[0] == "0 0.400000 0.450000 0.400000 0.500000"
    assert lines[1].split()[0] == "1"
    assert "names:\n  0: car\n  1: person" in detect.read("data.yaml").decode()

    seg = _zip(client.get(base, params={"format": "yolo-seg", "valPercent": 0}))
    seg_lines = seg.read(next(n for n in seg.namelist() if n.startswith("labels/train/"))).decode().strip().splitlines()
    assert len(seg_lines[0].split()) == 1 + 8  # box exported as 4-corner polygon
    assert len(seg_lines[1].split()) == 1 + 6  # triangle

    voc = _zip(client.get(base, params={"format": "voc", "includeImages": "false", "valPercent": 0}))
    xml = voc.read(next(n for n in voc.namelist() if n.startswith("Annotations/"))).decode()
    assert "<name>car</name>" in xml and "<xmin>40</xmin>" in xml
    assert not any(n.startswith("JPEGImages/") for n in voc.namelist())


def test_export_requires_matching_items_and_valid_format(client):
    project, _ = _setup_labeled_project(client)
    base = f"/api/platform/projects/{project['id']}/export"
    assert client.get(base, params={"format": "bogus"}).status_code == 400
    empty = client.get(base, params={"status": "done"})
    assert empty.status_code == 400 and "Nothing to export" in empty.json()["error"]


def test_export_splits_train_and_val(client):
    project = create_project(client)
    for index in range(5):
        image = upload_image(client, f"img{index}.png")
        add_item(client, project["id"], image["id"])
        client.post(f"/api/images/{image['id']}/annotations", json=box())
    archive = _zip(client.get(f"/api/platform/projects/{project['id']}/export", params={"format": "yolo", "valPercent": 20}))
    manifest = json.loads(archive.read("manifest.json"))
    assert manifest["train"] == 4 and manifest["val"] == 1


def test_import_coco_roundtrip(client):
    project, image = _setup_labeled_project(client)
    exported = _zip(client.get(f"/api/platform/projects/{project['id']}/export", params={"format": "coco", "valPercent": 0}))
    document = exported.read("annotations/instances_train.json")

    target = create_project(client, name="Target", labels=[])
    twin = upload_image(client, "street.png")
    add_item(client, target["id"], twin["id"])
    response = client.post(
        f"/api/platform/projects/{target['id']}/import/coco",
        files={"file": ("coco.json", document, "application/json")},
    )
    assert response.status_code == 200, response.text
    assert response.json()["created"] == 2 and response.json()["matchedImages"] == 1
    boxes = client.get(f"/api/images/{twin['id']}").json()["boxes"]
    assert {b["classification"] for b in boxes} == {"car", "person"}
    polygon = next(b for b in boxes if b["classification"] == "person")
    assert polygon["points"] == [[10.0, 10.0], [30.0, 10.0], [30.0, 30.0]]
    assert client.post(f"/api/platform/projects/{target['id']}/import/coco",
                       files={"file": ("x.json", b"not json", "application/json")}).status_code == 400


def test_autoannotate_image_maps_and_creates_labels(client, monkeypatch):
    from app.services import platform_ai

    detections = [
        {"name": "car", "confidence": 0.9, "x": 10, "y": 10, "width": 30, "height": 30},
        {"name": "dog", "confidence": 0.8, "x": 50, "y": 50, "width": 20, "height": 20,
         "points": [[50, 50], [70, 50], [70, 70]]},
    ]
    monkeypatch.setattr(platform_ai, "detect", lambda conn, model_id, frame, conf: detections)

    project = create_project(client, labels=["car"])
    image = upload_image(client)
    add_item(client, project["id"], image["id"])

    result = client.post(f"/api/platform/items/{image['id']}/autoannotate",
                         json={"createLabels": False}).json()
    assert result["created"] == 1 and result["skipped"] == 1

    result = client.post(f"/api/platform/items/{image['id']}/autoannotate", json={"createLabels": True}).json()
    assert result["created"] == 2
    boxes = result["item"]["boxes"]
    assert len(boxes) == 2 and all(b["aiGenerated"] and b["confidence"] for b in boxes)
    assert any(b.get("points") for b in boxes)
    labels = {l["name"] for l in client.get(f"/api/platform/projects/{project['id']}").json()["labels"]}
    assert labels == {"car", "dog"}


def test_models_endpoint(client):
    data = client.get("/api/platform/models").json()
    assert "available" in data and data["models"][0]["id"] == "yolo11n"


def test_video_tracks_labels_and_export(client, make_video):
    project = create_project(client)
    video = upload_video(client, make_video)
    add_item(client, project["id"], video["id"])

    detail = client.get(f"/api/platform/items/{video['id']}").json()
    assert detail["video"]["fps"] == pytest.approx(10, abs=0.1)
    assert detail["video"]["width"] == 160 and detail["video"]["frameCount"] == 30

    for timestamp, x in ((0, 6.0), (2000, 56.0)):
        client.post(
            f"/api/images/{video['id']}/annotations",
            json=box(id=f"kf-{timestamp}", trackId="trk-1", timestampMs=timestamp, x=x, y=33, width=19, height=25),
        )
    item = client.get(f"/api/platform/items/{video['id']}").json()
    assert {b["trackId"] for b in item["boxes"]} == {"trk-1"}

    relabeled = client.patch(f"/api/platform/items/{video['id']}/tracks/trk-1", json={"label": "person"}).json()
    assert {b["classification"] for b in relabeled["boxes"]} == {"person"}

    frame = client.get(f"/api/platform/items/{video['id']}/frame", params={"t": 1000})
    assert frame.status_code == 200 and frame.headers["content-type"] == "image/jpeg"
    assert frame.content[:2] == b"\xff\xd8"

    archive = _zip(client.get(
        f"/api/platform/projects/{project['id']}/export",
        params={"format": "coco", "frameStep": 5, "valPercent": 0},
    ))
    coco = json.loads(archive.read("annotations/instances_train.json"))
    frames = {img["source"]["frameIndex"]: img for img in coco["images"]}
    assert sorted(frames) == [0, 5, 10, 15, 20]  # track alive from 0 s to 2 s
    by_image = {a["image_id"]: a for a in coco["annotations"]}
    middle = by_image[frames[10]["id"]]
    assert middle["bbox"][0] == pytest.approx((6 + 25) / 100 * 160, abs=0.01)
    assert middle["track_id"] == "trk-1"
    assert any(n.startswith("images/train/") and n.endswith(".jpg") for n in archive.namelist())

    assert client.delete(f"/api/platform/items/{video['id']}/tracks/trk-1").status_code == 200
    assert client.delete(f"/api/platform/items/{video['id']}/tracks/trk-1").status_code == 404


def test_propagate_follows_moving_object(client, make_video):
    project = create_project(client)
    video = upload_video(client, make_video)
    add_item(client, project["id"], video["id"])
    # Square at x=10..40 px, y=40..70 px on a 160x120 frame.
    client.post(
        f"/api/images/{video['id']}/annotations",
        json=box(id="kf0", trackId="trk-1", timestampMs=0, x=10 / 160 * 100, y=40 / 120 * 100,
                 width=30 / 160 * 100, height=30 / 120 * 100),
    )
    response = client.post(f"/api/platform/items/{video['id']}/tracks/trk-1/propagate",
                           json={"fromMs": 0, "toMs": 1500, "stepMs": 500})
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["keyframes"] >= 2 and not result["stoppedEarly"]
    boxes = sorted((b for b in result["item"]["boxes"] if b.get("trackId") == "trk-1"), key=lambda b: b["timestampMs"])
    assert [b["timestampMs"] for b in boxes] == [0, 500, 1000, 1500]
    # The object moves 3 px per frame, i.e. 30 px/s at 10 fps -> ~18.75 percent of the width per second.
    assert boxes[-1]["x"] > boxes[0]["x"] + 15

    assert client.post(f"/api/platform/items/{video['id']}/tracks/trk-1/propagate",
                       json={"fromMs": 1000, "toMs": 500}).status_code == 400


def test_propagate_accepts_legacy_box_without_track_id(client, make_video):
    project = create_project(client)
    video = upload_video(client, make_video)
    add_item(client, project["id"], video["id"])
    client.post(
        f"/api/images/{video['id']}/annotations",
        json=box(id="legacy-1", timestampMs=0, x=10 / 160 * 100, y=40 / 120 * 100,
                 width=30 / 160 * 100, height=30 / 120 * 100),
    )
    response = client.post(f"/api/platform/items/{video['id']}/tracks/legacy-1/propagate",
                           json={"fromMs": 0, "toMs": 1000, "stepMs": 500})
    assert response.status_code == 200, response.text
    assert response.json()["keyframes"] >= 2


def test_autodetect_video_builds_tracks(client, make_video, monkeypatch):
    from app.services import platform_ai

    calls = []

    def fake_detect(conn, model_id, frame, conf):
        calls.append(frame.shape)
        index = len(calls)
        return [{"name": "block", "confidence": 0.9, "x": 5 + index * 3, "y": 30, "width": 20, "height": 25}]

    monkeypatch.setattr(platform_ai, "detect", fake_detect)
    project = create_project(client, labels=[])
    video = upload_video(client, make_video)
    add_item(client, project["id"], video["id"])

    result = client.post(f"/api/platform/items/{video['id']}/autoannotate", json={"sampleFps": 2}).json()
    assert result["tracks"] == 1 and result["sampledFrames"] == 6
    boxes = result["item"]["boxes"]
    assert len(boxes) == 6 and len({b["trackId"] for b in boxes}) == 1
    assert [b["timestampMs"] for b in sorted(boxes, key=lambda b: b["timestampMs"])] == [0, 500, 1000, 1500, 2000, 2500]
    assert client.get(f"/api/platform/projects/{project['id']}").json()["labels"][0]["name"] == "block"


def test_video_frame_segmentation_requires_video(client):
    response = client.post("/api/platform/items/img-1/segment", json={"timeMs": 0, "clicks": [{"x": 1, "y": 1, "label": 1}]})
    assert response.status_code == 400
