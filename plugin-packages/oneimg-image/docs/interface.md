# OneIMG 玩图接口

采用 Bearer 鉴权，配置字段为 `apiKey`。默认地址 `https://oneimg.cc/v1`，模型目录为 `GET /v1/models`，模型名读取目录，不在插件内固定。

## 提交

无参考图时使用 `POST /v1/images/generations` JSON；有参考图时使用 `POST /v1/images/edits` multipart。按 `images` 的顺序发送参考图，mask 单独传递；参考图最多 10 张，`imageCount` 最多 10。两条路径均由服务端构建，客户端不另做素材门禁。

`model`、`prompt`、`imageCount` 分别映射 model、prompt、n。`aspectRatio` 为比例时发送 aspect_ratio，为像素尺寸时原样发送 size。`quality` 为 1k/2k/4k 时发送 size_tier，否则发送上游质量字段 quality；`resolution` 也可提供 size_tier。未选择档位时由上游使用模型已开放的档位，不自动降档。`providerOptions.oneimg-image` 可设置 size_tier、output_format、response_format。输出默认 PNG 与 URL。

## 响应

同步响应的 data[].url 或 data[].b64_json 交给宿主下载、入库并回填原画布节点。Base64 保留 mime_type；缺失时识别实际图片格式。error.code 与 error.message 交给服务端现有错误处理。网络等待或响应不明不能作为再次扣费提交的依据。

<!-- BEEFTV_PLUGIN_MANIFEST_START -->
## Manifest 完整接口定义

以下 JSON 与插件包内实际 `manifest.json` 逐字段一致，覆盖插件身份、权限、配置、鉴权、参数、校验、创建、Agent、查询、取消、结果下载、响应和 Agent 响应映射。`documentation` 字段的值就是当前完整文档；为避免文档在自身内部无限递归，JSON 中仅用等义占位文本表示正文。

```json
{
  "apiVersion": "beeftv.plugin/v3",
  "id": "oneimg-image",
  "name": "OneIMG 玩图",
  "version": "1.0.0",
  "author": "影策 / Open AI Canvas contributors",
  "description": "OneIMG 玩图图片生成与参考图编辑协议。",
  "permissions": [
    "generation.run",
    "media.read"
  ],
  "configuration": {
    "fields": [
      {
        "name": "apiKey",
        "type": "secret",
        "label": "API Key",
        "required": true
      }
    ]
  },
  "contributes": {
    "providers": [
      {
        "id": "oneimg-image",
        "label": "OneIMG 玩图",
        "capabilities": [
          "image"
        ],
        "scopes": [
          "admin.system-channel",
          "user.custom-channel",
          "canvas",
          "creation",
          "agent"
        ],
        "baseUrl": "https://oneimg.cc",
        "requiresPublicMediaUrls": false,
        "auth": {
          "type": "bearer",
          "field": "apiKey"
        },
        "parameters": [
          {
            "name": "model",
            "type": "string",
            "required": true,
            "mapping": "model",
            "description": "图片模型 ID。"
          },
          {
            "name": "prompt",
            "type": "string",
            "required": true,
            "mapping": "prompt",
            "description": "图片提示词。"
          },
          {
            "name": "images",
            "type": "media[]",
            "required": false,
            "mapping": "provider image/reference fields",
            "description": "参考图或编辑源图，role 由业务层确定。"
          },
          {
            "name": "imageCount",
            "type": "integer",
            "required": false,
            "mapping": "n/sample_count",
            "description": "输出数量。"
          },
          {
            "name": "aspectRatio",
            "type": "string",
            "required": false,
            "mapping": "size / aspect_ratio",
            "description": "比例或尺寸，语义按协议说明。"
          },
          {
            "name": "resolution",
            "type": "string",
            "required": false,
            "mapping": "size_tier",
            "description": "分辨率档位。"
          },
          {
            "name": "quality",
            "type": "string",
            "required": false,
            "mapping": "quality / size_tier",
            "description": "质量档位。"
          },
          {
            "name": "providerOptions",
            "type": "object",
            "required": false,
            "mapping": "size_tier / output_format / response_format",
            "description": "插件命名空间内的厂商扩展字段。"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/v1/images/generations",
          "pathTemplate": {
            "$if": {
              "condition": {
                "$gt": [
                  {
                    "$len": {
                      "$ref": "request.images"
                    }
                  },
                  0
                ]
              },
              "then": "/v1/images/edits",
              "else": "/v1/images/generations"
            }
          },
          "contentType": "application/json",
          "contentTypeTemplate": {
            "$if": {
              "condition": {
                "$gt": [
                  {
                    "$len": {
                      "$ref": "request.images"
                    }
                  },
                  0
                ]
              },
              "then": "multipart/form-data",
              "else": "application/json"
            }
          },
          "body": {
            "model": {
              "$ref": "request.model"
            },
            "prompt": {
              "$ref": "request.prompt"
            },
            "n": {
              "$coalesce": [
                {
                  "$if": {
                    "condition": {
                      "$gt": [
                        {
                          "$ref": "request.imageCount"
                        },
                        0
                      ]
                    },
                    "then": {
                      "$ref": "request.imageCount"
                    },
                    "else": null
                  }
                },
                1
              ]
            },
            "size": {
              "$omitEmpty": {
                "$if": {
                  "condition": {
                    "$eq": [
                      {
                        "$len": {
                          "$split": [
                            {
                              "$lower": {
                                "$trim": {
                                  "$ref": "request.aspectRatio"
                                }
                              }
                            },
                            "x"
                          ]
                        }
                      },
                      2
                    ]
                  },
                  "then": {
                    "$lower": {
                      "$trim": {
                        "$ref": "request.aspectRatio"
                      }
                    }
                  },
                  "else": null
                }
              }
            },
            "aspect_ratio": {
              "$omitEmpty": {
                "$if": {
                  "condition": {
                    "$or": [
                      {
                        "$eq": [
                          {
                            "$len": {
                              "$split": [
                                {
                                  "$lower": {
                                    "$trim": {
                                      "$ref": "request.aspectRatio"
                                    }
                                  }
                                },
                                "x"
                              ]
                            }
                          },
                          2
                        ]
                      },
                      {
                        "$in": [
                          {
                            "$lower": {
                              "$trim": {
                                "$ref": "request.aspectRatio"
                              }
                            }
                          },
                          [
                            "",
                            "auto"
                          ]
                        ]
                      }
                    ]
                  },
                  "then": null,
                  "else": {
                    "$ref": "request.aspectRatio"
                  }
                }
              }
            },
            "size_tier": {
              "$omitEmpty": {
                "$coalesce": [
                  {
                    "$ref": "request.providerOptions.oneimg-image.size_tier"
                  },
                  {
                    "$if": {
                      "condition": {
                        "$in": [
                          {
                            "$lower": {
                              "$trim": {
                                "$ref": "request.quality"
                              }
                            }
                          },
                          [
                            "1k",
                            "2k",
                            "4k"
                          ]
                        ]
                      },
                      "then": {
                        "$lower": {
                          "$trim": {
                            "$ref": "request.quality"
                          }
                        }
                      },
                      "else": null
                    }
                  },
                  {
                    "$if": {
                      "condition": {
                        "$in": [
                          {
                            "$lower": {
                              "$trim": {
                                "$ref": "request.resolution"
                              }
                            }
                          },
                          [
                            "1k",
                            "2k",
                            "4k"
                          ]
                        ]
                      },
                      "then": {
                        "$lower": {
                          "$trim": {
                            "$ref": "request.resolution"
                          }
                        }
                      },
                      "else": null
                    }
                  }
                ]
              }
            },
            "quality": {
              "$omitEmpty": {
                "$if": {
                  "condition": {
                    "$or": [
                      {
                        "$in": [
                          {
                            "$lower": {
                              "$trim": {
                                "$ref": "request.quality"
                              }
                            }
                          },
                          [
                            "1k",
                            "2k",
                            "4k"
                          ]
                        ]
                      },
                      {
                        "$in": [
                          {
                            "$lower": {
                              "$trim": {
                                "$ref": "request.quality"
                              }
                            }
                          },
                          [
                            "",
                            "auto"
                          ]
                        ]
                      }
                    ]
                  },
                  "then": null,
                  "else": {
                    "$ref": "request.quality"
                  }
                }
              }
            },
            "output_format": {
              "$coalesce": [
                {
                  "$ref": "request.providerOptions.oneimg-image.output_format"
                },
                "png"
              ]
            },
            "response_format": {
              "$coalesce": [
                {
                  "$ref": "request.providerOptions.oneimg-image.response_format"
                },
                "url"
              ]
            }
          },
          "files": [
            {
              "name": "image",
              "source": {
                "$filter": {
                  "from": {
                    "$sortByOrder": {
                      "$ref": "request.images"
                    }
                  },
                  "as": "media",
                  "where": {
                    "$ne": [
                      {
                        "$ref": "media.role"
                      },
                      "mask"
                    ]
                  }
                }
              },
              "filename": "image.png"
            },
            {
              "name": "mask",
              "source": {
                "$first": {
                  "$filter": {
                    "from": {
                      "$sortByOrder": {
                        "$ref": "request.images"
                      }
                    },
                    "as": "media",
                    "where": {
                      "$eq": [
                        {
                          "$ref": "media.role"
                        },
                        "mask"
                      ]
                    }
                  }
                }
              },
              "filename": "mask.png"
            }
          ],
          "originPath": true
        },
        "response": {
          "status": "succeeded",
          "images": {
            "$map": {
              "from": {
                "$ref": "response.data"
              },
              "as": "item",
              "in": {
                "url": {
                  "$omitEmpty": {
                    "$ref": "item.url"
                  }
                },
                "mimeType": {
                  "$omitEmpty": {
                    "$ref": "item.mime_type"
                  }
                },
                "dataUrl": {
                  "$if": {
                    "condition": {
                      "$ref": "item.b64_json"
                    },
                    "then": {
                      "$concat": [
                        "data:",
                        {
                          "$coalesce": [
                            {
                              "$ref": "item.mime_type"
                            },
                            "image/png"
                          ]
                        },
                        ";base64,",
                        {
                          "$ref": "item.b64_json"
                        }
                      ]
                    },
                    "else": null
                  }
                }
              }
            }
          },
          "usage": {
            "$ref": "response.usage"
          },
          "errorPaths": [
            "error.code"
          ],
          "messagePaths": [
            "error.message"
          ],
          "detectImageMime": true
        },
        "presets": [
          {
            "id": "oneimg",
            "label": "OneIMG 玩图",
            "baseUrl": "https://oneimg.cc/v1"
          }
        ],
        "validations": [
          {
            "assert": {
              "$lte": [
                {
                  "$len": {
                    "$filter": {
                      "from": {
                        "$ref": "request.images"
                      },
                      "as": "image",
                      "where": {
                        "$ne": [
                          {
                            "$ref": "image.role"
                          },
                          "mask"
                        ]
                      }
                    }
                  }
                },
                10
              ]
            },
            "message": "参考图片最多 10 张"
          },
          {
            "assert": {
              "$lte": [
                {
                  "$ref": "request.imageCount"
                },
                10
              ]
            },
            "message": "每次最多生成 10 张图片"
          }
        ]
      }
    ]
  },
  "documentation": "<当前插件的完整 documentation，由 README.md 与 docs/interface.md 拼接而成；为避免 JSON 递归，此处不重复展开正文。>"
}
```
<!-- BEEFTV_PLUGIN_MANIFEST_END -->
