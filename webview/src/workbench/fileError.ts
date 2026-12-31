const fileErrors: Record<string, string> = {
  "Unknown workspace": "工作区不存在",
  "Unknown root": "工作树不存在",
  "Outside the authorized checkout": "路径超出已授权的工作树",
  "No such file or directory": "文件或目录不存在",
  "Not a regular file": "不是常规文件",
  "Not a file": "不是文件",
  "No longer readable": "文件已不可读",
  "Permission denied": "没有读取权限",
  "Failed to fetch": "无法连接到服务器",
  "Not Found": "找不到请求的资源",
  Forbidden: "访问被拒绝",
  "Internal Server Error": "服务器内部错误",
};

export function fileError(message: string) {
  return Object.hasOwn(fileErrors, message) ? fileErrors[message] : message;
}
