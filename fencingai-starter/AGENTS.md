# Sports motion skill (FencingAI Pose API)

This folder has a skill that turns any sports video into 3D joint data, in `.claude/skills/fencingai-pose3d`.
Read `.claude/skills/fencingai-pose3d/SKILL.md` before you use it and follow it.
The API key is already set in `.claude/skills/fencingai-pose3d/.env`. Never print it or put it in code you write.

**Always ask the user which model to use before you analyze a new video:** the fast one that runs on
their computer (free, seconds, best for one person clearly in view), or the FencingAI model online (uses tokens,
better with several people, and for distance and jump height). Say which you recommend and why, then
wait for the answer. The skill's section 2 has the words to use.
