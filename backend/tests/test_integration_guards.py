import pytest
from app import coach, llm, pose_engine
from app.errors import PoseError
from .runner import make


@pytest.mark.parametrize("change", ["units", "model", "names", "single_frame"])
def test_unusable_data_rejected_before_queue(change):
    pose = make()
    if change == "units":
        pose["coordinate_system"]["units"] = "cm"
    elif change == "model":
        del pose["model"]
    elif change == "names":
        pose["joint_names"] = [pose["joint_names"][1], *pose["joint_names"][1:]]
    else:
        pose["frames"] = pose["frames"][:1]
    with pytest.raises(PoseError):
        pose_engine.check(pose)


def test_pain_uses_local_notice_even_with_llm(monkeypatch):
    monkeypatch.setattr(llm, "allowed_for", lambda *args: True)
    monkeypatch.setattr(coach, "_latest", lambda _: [])
    sent = []
    monkeypatch.setattr(llm, "ask", lambda _, messages: sent.extend(messages) or "OK")
    injury = {"role":"user", "content":"My knee hurts when I sprint"}
    response = coach.chat("test", injury["content"], None, {}, False, [])
    assert response["answer"] == coach.SAFETY and not sent
    coach.chat("test", "Show progress", None, {}, False, [injury, {"role":"assistant","content":coach.SAFETY}])
    assert [m["content"] for m in sent] == ["Show progress"]
