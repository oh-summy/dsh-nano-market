import { UI_TOKENS } from "./tokens-ui.js";
import { bindPopoverOutsideDismiss } from "./picker.js";

// 原地抖动动画 CSS：首次点击删除时触发，搭配二次确认图标/文案提示，无需笨重的模态框
export const CONFIRM_DELETE_CSS = [
  "@keyframes dvscConfirmShake{0%,100%{transform:translateX(0)}18%{transform:translateX(-3px)}36%{transform:translateX(3px)}54%{transform:translateX(-2px)}72%{transform:translateX(2px)}}",
  ".dvsc-shake-run{animation:dvscConfirmShake .36s ease-in-out}"
].join(String.fromCharCode(10));

// 通用二次确认删除/关闭按钮工厂：
// 第一次点击 -> 原地抖动 + 变成浅红确认态（问号或自定义确认文案），超时（默认 3s）自动复原或点击外部自动取消确认；
// 第二次点击 -> 才真正执行 onConfirm。
// 资源安全：所有 setTimeout 定时器与外部点击 mousedown 监听都在组件卸载或状态变化时严格清理，零内存/监听器泄漏。
export function createConfirmDeleteButton(React) {
  const h = React.createElement;
  function ConfirmDeleteButton(props) {
    const [confirming, setConfirming] = React.useState(false);
    const [shakeSeq, setShakeSeq] = React.useState(0);
    const timerRef = React.useRef(null);
    const btnRef = React.useRef(null);

    const clearTimer = () => { if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; } };
    const timeoutMs = Number(props.timeoutMs) > 0 ? Number(props.timeoutMs) : 3000;

    // 组件卸载时清理定时器，防内存泄漏
    React.useEffect(() => { return () => { clearTimer(); }; }, []);

    // 确认态下点击按钮外部自动取消确认（复原为普通删除图标，不执行删除）
    React.useEffect(() => {
      if (!confirming || typeof document === "undefined") return undefined;
      return bindPopoverOutsideDismiss(document, (target) => Boolean(btnRef.current && btnRef.current.contains(target)), () => {
        clearTimer();
        setConfirming(false);
      });
    }, [confirming]);

    const size = Number(props.size) > 0 ? Number(props.size) : 28;
    const compact = props.compact === true;
    const radius = props.radius || UI_TOKENS.radius.sm;
    const tc = UI_TOKENS.color;

    const handleClick = (e) => {
      if (e && typeof e.stopPropagation === "function") e.stopPropagation();
      if (!confirming) {
        clearTimer();
        setConfirming(true);
        setShakeSeq((n) => n + 1);
        timerRef.current = setTimeout(() => { timerRef.current = null; setConfirming(false); }, timeoutMs);
        return;
      }
      clearTimer();
      setConfirming(false);
      if (typeof props.onConfirm === "function") props.onConfirm(e);
    };

    const baseIdle = Object.assign({
      height: size + "px",
      minWidth: size + "px",
      width: compact ? size + "px" : (props.fixedWidth ? size + "px" : "auto"),
      padding: compact || props.fixedWidth ? "0" : "0 7px",
      borderRadius: radius,
      border: UI_TOKENS.borderWidth + " solid " + tc.borderBase,
      background: UI_TOKENS.color.surface,
      color: tc.dangerText,
      cursor: "pointer",
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      gap: "3px",
      fontSize: "11.5px",
      fontWeight: 600,
      lineHeight: 1,
      fontFamily: "inherit",
      boxSizing: "border-box",
      flex: "none",
      transition: "background-color .14s ease,border-color .14s ease,color .14s ease",
    }, props.idleStyle || {});

    const activeStyle = {
      background: tc.dangerBg,
      border: UI_TOKENS.borderWidth + " solid " + tc.dangerBorder,
      color: tc.dangerText,
      boxShadow: "0 0 0 2px rgba(220,38,38,0.08)",
    };

    const passThrough = props.buttonProps || {};
    const defaultTrash = h("svg", { width: compact ? 11 : 13, height: compact ? 11 : 13, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.85, strokeLinecap: "round", strokeLinejoin: "round", style: { flex: "none", display: "block" } },
      h("path", { d: "M3 6h18" }),
      h("path", { d: "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" }),
      h("path", { d: "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" }),
      h("path", { d: "M10 11v6M14 11v6" })
    );

    return h("button", Object.assign({
      type: "button",
      ref: btnRef,
      title: confirming ? (props.confirmTitle || "再次点击确认，点空白处取消") : (props.title || props.label || "删除"),
      "aria-label": confirming ? "确认执行" + (props.label || "删除") : (props.label || "删除"),
      "data-confirm-state": confirming ? "confirming" : "idle",
      onClick: handleClick,
      style: Object.assign({}, baseIdle, confirming ? activeStyle : {}),
    }, passThrough),
      h("span", {
        key: confirming ? ("shake_" + shakeSeq) : "idle",
        className: confirming ? "dvsc-shake-run" : undefined,
        style: { display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "3px", pointerEvents: "none" },
      },
        confirming
          ? (props.confirmContent || (compact ? "?" : "确认?"))
          : (props.icon || defaultTrash)
      )
    );
  }
  return { ConfirmDeleteButton, CONFIRM_DELETE_CSS };
}

