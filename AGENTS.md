Always ensure that any file is within 1000 lines of code. If not, then refactor.
Follow Trunk Based Development instead of gitflow. Always create a new feature branch whenever you are working on a new feature.
After a feature is developed:
    1. For testing the application use opencode glm 5.3 low reasoning effort as the teacher.
    2. For code review use opencode deepseek v4.1-flash at high reasoning effort.
    3. Start the GLM live test and the DeepSeek review at the same time, in parallel, as soon as the feature is ready. Never one after the other.
    4. Prompt the DeepSeek high review to finish within 15 minutes (say so in its prompt), and enforce it with a 15-minute timeout.
No fallbacks should be implemented. Fail fast is the strategy.
Do not use worktrees until explicitly approved by user.