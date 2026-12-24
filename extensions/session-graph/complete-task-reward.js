export async function completeTaskReward(request, nodeId, toast, refresh) {
  try {
    const saved = await request("SG_COMPLETE_MANUALLY", { nodeId });
    refresh();
    if (saved.queued) { toast("任务已暂存，连接恢复后会完成并结算"); return; }
    if (saved.rewardKey) {
      for (const delay of [0, 250, 700, 1400]) {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        const receipt = await request("SG_TASK_REWARD_RECEIPT", { key: saved.rewardKey }).catch(() => null);
        if (receipt?.alreadyCompleted || receipt?.reward?.status === "revoked") {
          toast("任务已完成，本次未新增奖励"); return;
        }
        if (receipt?.reward) {
          toast(`任务已完成：到账 ${receipt.reward.units} 点，抵扣 ${receipt.reward.offset_units} 点`);
          return;
        }
      }
    }
    toast("任务已完成，奖励结算中");
  } catch (error) {
    toast(error.message || "任务完成失败", true);
  }
}
