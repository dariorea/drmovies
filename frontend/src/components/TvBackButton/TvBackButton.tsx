
import { useEffect, useRef } from "react"
import { useNavigate } from "react-router-dom"
import { App } from "@capacitor/app"

export const TvBackButton = () => {

    const navigate = useNavigate()
    const sourceMenuOpenRef = useRef(false)

    useEffect(() => {

        const handleSourceMenuState = (event: Event) => {
            const customEvent = event as CustomEvent<{ open: boolean }>

            sourceMenuOpenRef.current = Boolean(
                customEvent.detail?.open
            )
        }

        const handleBack = () => {

            if (sourceMenuOpenRef.current) {
                window.dispatchEvent(
                    new CustomEvent("drmovies:source-menu-back")
                )
                return
            }

            navigate(-1)
        }

        const handleKeyDown = (event: KeyboardEvent) => {

            const backKeys = [
                "Escape",
                "BrowserBack",
                "GoBack"
            ]

            if (!backKeys.includes(event.key)) {
                return
            }

            event.preventDefault()

            if (sourceMenuOpenRef.current) {
                event.stopPropagation()
                window.dispatchEvent(
                    new CustomEvent("drmovies:source-menu-back")
                )
                return
            }

            navigate(-1)
        }

        window.addEventListener(
            "drmovies:source-menu-state",
            handleSourceMenuState
        )

        window.addEventListener(
            "keydown",
            handleKeyDown
        )

        const backButtonListener = App.addListener(
            "backButton",
            handleBack
        )

        return () => {

            window.removeEventListener(
                "drmovies:source-menu-state",
                handleSourceMenuState
            )

            window.removeEventListener(
                "keydown",
                handleKeyDown
            )

            backButtonListener.then(
                listener => listener.remove()
            )
        }

    }, [navigate])

    return null
}
